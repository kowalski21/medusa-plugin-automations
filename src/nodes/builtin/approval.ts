import { MedusaError } from "@medusajs/framework/utils"
import { EMAIL, recipients } from "../../notify"
import { NodeDefinition } from "../registry"

type Unit = "minutes" | "hours" | "days"

type ApprovalParameters = {
  title?: string
  message?: string
  timeout?: number
  timeout_unit?: Unit
  /** The first version of this node counted in hours only; saved automations still use it. */
  timeout_hours?: number
  reminder_after?: number
  reminder_unit?: Unit
  reminder_to?: string | string[]
  reminder_template?: string
}

const UNIT_MS: Record<Unit, number> = { minutes: 60_000, hours: 3_600_000, days: 86_400_000 }
export const DEFAULT_APPROVAL_MS = 7 * UNIT_MS.days
export const MAX_APPROVAL_MS = 90 * UNIT_MS.days
/** The maintenance job runs once a minute, so nothing shorter can be honoured. */
export const MIN_APPROVAL_MS = UNIT_MS.minutes

export type ApprovalDecision = "approved" | "rejected" | "timed_out"

const isSet = (value: unknown) => value !== undefined && value !== null && value !== ""
const isExpression = (value: unknown) => typeof value === "string" && value.startsWith("=")
const unitOf = (value: unknown): Unit | null => (value === undefined || value === "" || value === null ? "hours" : value === "minutes" || value === "hours" || value === "days" ? value : null)

/** A number and its unit as milliseconds, or an explanation of what is wrong. */
function toMs(label: string, amount: unknown, unit: unknown): number | string {
  const u = unitOf(unit)
  if (!u) return `${label}: the unit must be minutes, hours or days`
  const n = Number(amount)
  if (!Number.isFinite(n)) return `${label}: ${String(amount)} is not a number`
  const ms = n * UNIT_MS[u]
  if (ms < MIN_APPROVAL_MS || ms > MAX_APPROVAL_MS) return `${label}: must be between 1 minute and 90 days`
  return ms
}

/** How long a person has: `timeout` in `timeout_unit` (hours by default), else the old `timeout_hours`, else 7 days. */
export function timeoutMs(parameters: ApprovalParameters): number | string {
  if (isSet(parameters.timeout)) return toMs("timeout", parameters.timeout, parameters.timeout_unit)
  if (isSet(parameters.timeout_hours)) return toMs("timeout_hours", parameters.timeout_hours, "hours")
  return DEFAULT_APPROVAL_MS
}

/** How long before the reminder is due, or null when there is no reminder. */
export function reminderMs(parameters: ApprovalParameters): number | string | null {
  return isSet(parameters.reminder_after) ? toMs("reminder_after", parameters.reminder_after, parameters.reminder_unit) : null
}

/** What the node gives on to the next one: its input, with how it was decided added as `approval`. */
export function approvalResult(
  input: unknown,
  decision: ApprovalDecision,
  details: { comment?: string | null; decided_by?: string | null } = {}
): { output: unknown; branch: ApprovalDecision } {
  const base = input && typeof input === "object" && !Array.isArray(input) ? (input as object) : { value: input }
  return {
    branch: decision,
    output: {
      ...base,
      approval: {
        decision,
        approved: decision === "approved",
        comment: details.comment ?? null,
        decided_by: details.decided_by ?? null,
        decided_at: new Date().toISOString(),
      },
    },
  }
}

const UNIT_SCHEMA = { type: "string", enum: ["minutes", "hours", "days"], default: "hours" }

/**
 * Parks a durable run until a person decides in the admin (Automations → Approvals, or the run's
 * page). Costs nothing while waiting. If nobody decides in time the run goes on through the
 * `timed_out` output. An optional reminder is raised part-way: an event, and an email if asked.
 */
export const approvalNode: NodeDefinition<ApprovalParameters> = {
  type: "approval",
  label: "Human approval",
  description:
    "Pauses the run until someone approves or rejects it in the admin. Continues through approved, rejected, or timed_out when nobody decides in time. Durable mode only.",
  durableOnly: true,
  outputs: ["approved", "rejected", "timed_out"],
  parameters: {
    type: "object",
    properties: {
      title: { type: "string", description: "What is being approved, such as Refund order #1042." },
      message: { type: "string", description: "Details for the person deciding." },
      timeout: { type: "number", description: "How long they have before it times out. Defaults to 7 days; 1 minute to 90 days." },
      timeout_unit: { ...UNIT_SCHEMA, description: "Minutes, hours or days." },
      timeout_hours: { type: "number", deprecated: true, description: "Older setting, in hours. Use timeout and timeout_unit." },
      reminder_after: { type: "number", description: "Remind after this long if nobody has decided. Must be shorter than the timeout. Leave empty for no reminder." },
      reminder_unit: { ...UNIT_SCHEMA, description: "Minutes, hours or days." },
      reminder_to: { description: "Who to email the reminder to (an address, a comma list, or a list). Without it the reminder is shown on the Approvals page and raises the event automation.approval.reminder." },
      reminder_template: { type: "string", description: "Notification template for the reminder email. Without it a plain message is sent." },
    },
  },
  check: (parameters) => {
    const problems: string[] = []
    // the timeout the reminder is compared with: known when it is a plain number or left at the default
    const timeoutGiven = isSet(parameters.timeout) || isSet(parameters.timeout_hours)
    const timeoutIsPlain = !isExpression(parameters.timeout) && !isExpression(parameters.timeout_hours) && !isExpression(parameters.timeout_unit)
    let timeout: number | undefined = timeoutGiven ? undefined : DEFAULT_APPROVAL_MS
    if (timeoutGiven && timeoutIsPlain) {
      const result = timeoutMs(parameters)
      if (typeof result === "string") problems.push(`parameters.${result}`)
      else timeout = result
    }
    if (isSet(parameters.reminder_after) && !isExpression(parameters.reminder_after) && !isExpression(parameters.reminder_unit)) {
      const result = reminderMs(parameters)
      if (typeof result === "string") problems.push(`parameters.${result}`)
      else if (result !== null && timeout !== undefined && result >= timeout) {
        problems.push("parameters.reminder_after: must be shorter than the timeout")
      }
    }
    if (isSet(parameters.reminder_to) && !isExpression(parameters.reminder_to)) {
      const bad = recipients(parameters.reminder_to).find((a) => !EMAIL.test(a))
      if (bad) problems.push(`parameters.reminder_to: "${bad}" is not an email address`)
    }
    return problems
  },
  execute: () => {
    throw new MedusaError(MedusaError.Types.NOT_ALLOWED, "The approval node needs execution_mode durable")
  },
  suspend: ({ parameters, automation }) => {
    const timeout = timeoutMs(parameters)
    if (typeof timeout === "string") throw new MedusaError(MedusaError.Types.INVALID_DATA, `approval: ${timeout}`)
    const reminder = reminderMs(parameters)
    if (typeof reminder === "string") throw new MedusaError(MedusaError.Types.INVALID_DATA, `approval: ${reminder}`)
    if (reminder !== null && reminder >= timeout) {
      throw new MedusaError(MedusaError.Types.INVALID_DATA, "approval: reminder_after must be shorter than the timeout")
    }
    const to = recipients(parameters.reminder_to)
    const bad = to.find((a) => !EMAIL.test(a))
    if (bad) throw new MedusaError(MedusaError.Types.INVALID_DATA, `approval: reminder_to "${bad}" is not an email address`)

    const text = (v: unknown) => (!isSet(v) ? undefined : String(v).slice(0, 2000))
    const now = Date.now()
    return {
      resume_at: new Date(now + timeout),
      pending: {
        kind: "approval",
        title: text(parameters.title) ?? `Approval needed in ${automation.name}`,
        ...(text(parameters.message) ? { message: text(parameters.message) } : {}),
        ...(reminder !== null ? { remind_at: new Date(now + reminder).toISOString() } : {}),
        ...(reminder !== null && to.length ? { remind_to: to } : {}),
        ...(reminder !== null && text(parameters.reminder_template) ? { remind_template: text(parameters.reminder_template) } : {}),
      },
    }
  },
  timeoutResult: (input) => approvalResult(input, "timed_out"),
}
