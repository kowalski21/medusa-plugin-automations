import { MedusaContainer } from "@medusajs/framework/types"
import { MedusaError, Modules } from "@medusajs/framework/utils"

export const EMAIL = /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/

/** An address, a comma or semicolon list, or an array, as a clean list. */
export function recipients(value: unknown): string[] {
  const list = Array.isArray(value) ? value : typeof value === "string" ? value.split(/[,;]/) : []
  return list.map((entry) => String(entry).trim()).filter(Boolean)
}

export type NotifyArgs = {
  to: string[]
  channel?: string
  template?: string
  data?: unknown
  from?: string
  content?: { subject?: string; html?: string; text?: string }
  deliveryKey?: [string, string]
  resource_id: string
  /** Names the node in error messages, such as `send_email`. */
  label: string
}

/**
 * Sends one notification per address through Medusa's notification module and returns their
 * ids. Fails with a message that says what is missing when there is no module or provider.
 */
export async function sendNotifications(container: MedusaContainer, args: NotifyArgs): Promise<string[]> {
  let notifications: any
  try {
    notifications = container.resolve(Modules.NOTIFICATION)
  } catch {
    throw new MedusaError(MedusaError.Types.NOT_FOUND, `${args.label}: the notification module is not available in this application`)
  }

  const channel = args.channel || "email"
  const data = args.data
  const payload = args.to.map((address) => ({
    to: address,
    channel,
    template: args.template || "",
    data: data && typeof data === "object" ? data : { value: data },
    ...(args.from ? { from: args.from } : {}),
    ...(args.content ? { content: args.content } : {}),
    trigger_type: "automation",
    resource_id: args.resource_id,
    resource_type: "automation_run",
  }))

  if (args.deliveryKey) {
    const ids: string[] = []
    for (const message of payload) {
      const key = JSON.stringify([...args.deliveryKey, channel, message.to])
      ids.push(await sendOnce(notifications, message, key))
    }
    return ids
  }

  let created: any
  try {
    created = await notifications.createNotifications(payload)
  } catch (error: any) {
    const message = String(error?.message ?? error)
    throw new MedusaError(
      MedusaError.Types.UNEXPECTED_STATE,
      /provider/i.test(message) && /channel/i.test(message)
        ? `${args.label}: no notification provider is set up for the "${channel}" channel`
        : `${args.label}: ${message}`
    )
  }
  return (Array.isArray(created) ? created : [created]).map((n: any) => n?.id).filter(Boolean)
}

// Medusa inserts the unique key before calling the provider. Only a confirmed
// failure permits a fresh attempt, shared by all workers retrying that failure.
async function sendOnce(notifications: any, message: object, key: string): Promise<string> {
  let attempt = key
  const lookup = async () => {
    const [row] = await notifications.listNotifications({ idempotency_key: attempt })
    return row
  }
  let existing = await lookup()
  while (existing?.status === "failure") {
    attempt = JSON.stringify([key, existing.id])
    existing = await lookup()
  }
  if (!existing) {
    try {
      const [created] = await notifications.createNotifications([{ ...message, idempotency_key: attempt }])
      if (created?.status === "success") return created.id
    } catch (error) {
      // A concurrent insert can win the unique key between lookup and creation.
      existing = await lookup()
      if (!existing || existing.status === "failure") throw error
    }
    existing ??= await lookup()
  }
  // Another worker may still be waiting on the provider after committing
  // its insert. Share its result without ever resending a pending message.
  for (let delay = 50; existing?.status === "pending" && delay <= 800; delay *= 2) {
    await new Promise((resolve) => setTimeout(resolve, delay))
    existing = await lookup()
  }
  if (existing?.status === "success") return existing.id
  throw new Error("send_email: delivery is unconfirmed. Check the notification before retrying.")
}
