import { createHash } from "node:crypto"
import type AutomationModuleService from "../../modules/automation/service"
import { AUTOMATION_MODULE } from "../../types"
import { seal, unseal } from "../../durable/execution-data"
import type { NodeDefinition, NodeExecuteArgs } from "../registry"

const key = { type: "string", description: "Shared within this automation and node type. Use an expression for a per-record key." }
const seconds = { type: "integer", minimum: 1, maximum: 7776000, description: "Seconds, up to 90 days." }
const ttl = { ...seconds, description: "Optional lifetime in seconds. Leave blank to keep indefinitely." }

function text(value: unknown, field: string): string {
  if (typeof value !== "string" || !value.trim()) throw new Error(`${field} must be a non-empty string`)
  return value
}

function positive(value: number, field: string, max = 7776000) {
  if (!Number.isInteger(value) || value < 1 || value > max) throw new Error(`${field} must be an integer between 1 and ${max}`)
  return value
}

export function stateId(owner: string, type: string, name: string) {
  return createHash("sha256").update(JSON.stringify([owner, type, text(name, "key")])).digest("hex")
}

async function accessState(args: NodeExecuteArgs, type: string) {
  const { container, automation, parameters: p, input, durable } = args
  const service = container.resolve<AutomationModuleService>(AUTOMATION_MODULE)
  const id = stateId(automation.id, type, p.key)
  return service.withAutomationLock(automation.id, async (_, context) => {
    const db = context.transactionManager
    const [row] = await db.execute("select payload from automation_state where id = ? and (expires_at is null or expires_at > clock_timestamp())", [id])
    const save = async (payload: string, lifetime?: number) => {
      const duration = lifetime == null ? null : positive(lifetime, "seconds")
      await db.execute(`insert into automation_state (id, automation_id, payload, expires_at)
        values (?, ?, ?, clock_timestamp() + ?::integer * interval '1 second')
        on conflict (id) do update set payload = excluded.payload, expires_at = excluded.expires_at, updated_at = now()`,
        [id, automation.id, payload, duration])
    }
    // A durable step can be delivered again after committing its decision.
    const token = durable && JSON.stringify([durable.run_id, durable.node_id])
    if (type === "run_once") {
      if (!row) await save(token || "claimed", p.ttl_seconds)
      return { output: input, branch: row && row.payload !== token ? "duplicate" : "first" }
    }
    if (type === "rate_limit") {
      const limit = positive(p.limit, "limit", 10000)
      positive(p.seconds, "seconds")
      const window = row ? JSON.parse(row.payload) : { count: 0, tokens: [] }
      if (token && window.tokens.includes(token)) return { output: input, branch: "allowed" }
      if (window.count >= limit) return { output: input, branch: "limited" }
      window.count++
      if (token) window.tokens.push(token)
      const payload = JSON.stringify(window)
      if (!row) await save(payload, p.seconds)
      else await db.execute("update automation_state set payload = ?, updated_at = now() where id = ?", [payload, id])
      return { output: input, branch: "allowed" }
    }
    if (p.operation === "set") {
      if (p.value === undefined) throw new Error("Set requires a value")
      await save(seal(container, { value: p.value }), p.ttl_seconds)
      return { output: { input, found: true, value: p.value } }
    }
    if (p.operation === "delete") await db.execute("delete from automation_state where id = ?", [id])
    else if (p.operation !== "get") throw new Error("Choose get, set or delete")
    const value = row ? unseal<{ value: unknown }>(container, row.payload).value : null
    return { output: { input, found: Boolean(row), value } }
  })
}

export const runOnce: NodeDefinition = {
  type: "run_once", label: "Run Once",
  description: "Claim a key before continuing. Later runs take duplicate, even if downstream work failed.",
  outputs: ["first", "duplicate"],
  parameters: { type: "object", required: ["key"], properties: { key, ttl_seconds: ttl } },
  execute: args => accessState(args, "run_once"),
}

export const rateLimit: NodeDefinition = {
  type: "rate_limit", label: "Rate Limit",
  description: "Allow up to the limit per key in a fixed window starting with the first accepted run.",
  outputs: ["allowed", "limited"],
  parameters: { type: "object", required: ["key", "limit", "seconds"], properties: {
    key, limit: { type: "integer", minimum: 1, maximum: 10000 }, seconds,
  } },
  execute: args => accessState(args, "rate_limit"),
}

export const persistentStorage: NodeDefinition = {
  type: "persistent_storage", label: "Persistent Storage",
  description: "Get, set or delete encrypted JSON. Returns input, found and value. Delete returns the previous value.",
  parameters: { type: "object", required: ["operation", "key"], properties: {
    operation: { enum: ["get", "set", "delete"] }, key, value: { description: "JSON value for set." }, ttl_seconds: ttl,
  } },
  execute: args => accessState(args, "persistent_storage"),
}

function durableOnly(): never {
  throw new Error("This node needs durable mode")
}

export const debounce: NodeDefinition = {
  type: "debounce", label: "Debounce", durableOnly: true,
  description: "After a quiet period, continue with the latest input for this key. Earlier waits take superseded.",
  outputs: ["latest", "superseded"],
  parameters: { type: "object", required: ["key", "seconds"], properties: { key, seconds } },
  execute: durableOnly,
  suspend: ({ parameters }) => {
    text(parameters.key, "key")
    return { resume_at: new Date(Date.now() + positive(parameters.seconds, "seconds") * 1000) }
  },
}

export const waitForEvent: NodeDefinition = {
  type: "wait_for_event", label: "Wait for Event", durableOnly: true,
  description: "Wait for a named event. Optionally match a top-level data field. Matched returns { input, event }, timeout passes input through.",
  outputs: ["matched", "timeout"],
  parameters: { type: "object", required: ["event", "seconds"], properties: {
    event: { type: "string" }, seconds, field: { type: "string" }, expected: { description: "Exact string, number or boolean to match." },
  } },
  execute: durableOnly,
  suspend: ({ parameters: p }) => {
    text(p.event, "event")
    if (p.field || p.expected !== undefined) {
      text(p.field, "field")
      if (!["string", "number", "boolean"].includes(typeof p.expected)) throw new Error("Set an expected field value")
    }
    return { resume_at: new Date(Date.now() + positive(p.seconds, "seconds") * 1000) }
  },
  timeoutResult: input => ({ output: input, branch: "timeout" }),
}
