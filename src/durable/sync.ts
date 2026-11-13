import { randomUUID } from "node:crypto"
import Redis from "ioredis"

/**
 * Keeps every server and worker process holding the same compiled versions.
 *
 * Each process publishes a heartbeat key. To activate a new version, the
 * process that saved it announces it on a channel; every live process
 * compiles it and acknowledges. The caller only switches new runs to the
 * version once all live processes have acknowledged.
 */

const CHANNEL = "automations:compile"
const INSTANCE_KEY = "automations:instance:"
const ACK_KEY = "automations:ack:"
const HEARTBEAT_MS = 5_000
const HEARTBEAT_TTL_S = 15

type Logger = { info(m: string): void; warn(m: string): void; error(m: string): void }

type State = {
  instanceId: string
  redis: Redis
  subscriber: Redis
  heartbeat: NodeJS.Timeout
}

let state: State | undefined

export type CompileCallback = (
  automationId: string,
  version: number
) => Promise<void>

export function syncInstanceId(): string | undefined {
  return state?.instanceId
}

export async function startSync(args: {
  redisUrl: string
  compile: CompileCallback
  logger: Logger
}): Promise<void> {
  if (state) {
    return
  }

  const { redisUrl, compile, logger } = args
  const instanceId = randomUUID()
  const redis = new Redis(redisUrl, { maxRetriesPerRequest: 3 })
  const subscriber = new Redis(redisUrl, { maxRetriesPerRequest: 3 })

  const beat = () =>
    redis
      .set(`${INSTANCE_KEY}${instanceId}`, "1", "EX", HEARTBEAT_TTL_S)
      .catch((error) => logger.warn(`Automation heartbeat failed: ${error.message}`))

  subscriber.on("message", async (_channel, message) => {
    try {
      const { request_id, automation_id, version } = JSON.parse(message)
      await compile(automation_id, version)
      await redis.sadd(`${ACK_KEY}${request_id}`, instanceId)
      await redis.expire(`${ACK_KEY}${request_id}`, 60)
    } catch (error) {
      // No acknowledgement: the publisher will refuse to activate the version.
      logger.error(
        `Automation version could not be compiled on this instance: ${
          (error as Error).message
        }`
      )
    }
  })

  await subscriber.subscribe(CHANNEL)
  await beat()

  const heartbeat = setInterval(beat, HEARTBEAT_MS)
  heartbeat.unref()

  state = { instanceId, redis, subscriber, heartbeat }
}

export async function stopSync(): Promise<void> {
  if (!state) {
    return
  }
  const current = state
  state = undefined
  clearInterval(current.heartbeat)
  await current.redis.del(`${INSTANCE_KEY}${current.instanceId}`).catch(() => {})
  current.subscriber.disconnect()
  current.redis.disconnect()
}

/**
 * Asks every live process to compile a version and waits for all of them.
 * Returns the instances that did not answer in time. With no sync running
 * (a single process, no Redis) there is nobody to ask.
 */
export async function announceVersion(
  automationId: string,
  version: number,
  { timeoutMs = 5_000 }: { timeoutMs?: number } = {}
): Promise<{ missing: string[] }> {
  if (!state) {
    return { missing: [] }
  }

  const { redis } = state
  const requestId = randomUUID()

  const live = new Set<string>()
  let cursor = "0"
  do {
    const [next, keys] = await redis.scan(
      cursor,
      "MATCH",
      `${INSTANCE_KEY}*`,
      "COUNT",
      100
    )
    cursor = next
    for (const key of keys) {
      live.add(key.slice(INSTANCE_KEY.length))
    }
  } while (cursor !== "0")

  await redis.publish(
    CHANNEL,
    JSON.stringify({ request_id: requestId, automation_id: automationId, version })
  )

  const deadline = Date.now() + timeoutMs
  let acked = new Set<string>()
  while (Date.now() < deadline) {
    acked = new Set(await redis.smembers(`${ACK_KEY}${requestId}`))
    if ([...live].every((id) => acked.has(id))) {
      return { missing: [] }
    }
    await new Promise((resolve) => setTimeout(resolve, 100))
  }

  return { missing: [...live].filter((id) => !acked.has(id)) }
}
