import { MedusaError } from "@medusajs/framework/utils"
import { NodeDefinition } from "../registry"

type ApprovalParameters = {
  title?: string
  message?: string
  timeout_hours?: number
}

export const DEFAULT_APPROVAL_HOURS = 24 * 7
export const MAX_APPROVAL_HOURS = 24 * 90

export type ApprovalDecision = "approved" | "rejected" | "timed_out"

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

/**
 * Parks a durable run until a person decides in the admin (Automations → Approvals, or the run's
 * page). Costs nothing while waiting. If nobody decides in time the run goes on through the
 * `timed_out` output.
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
      timeout_hours: { type: "number", description: "Hours to wait before it times out. Defaults to 168 (7 days), at most 2160." },
    },
  },
  check: ({ timeout_hours }) =>
    typeof timeout_hours === "number" && (timeout_hours <= 0 || timeout_hours > MAX_APPROVAL_HOURS)
      ? ["parameters.timeout_hours: must be more than 0 and at most 2160 (90 days)"]
      : [],
  execute: () => {
    throw new MedusaError(MedusaError.Types.NOT_ALLOWED, "The approval node needs execution_mode durable")
  },
  suspend: ({ parameters, automation }) => {
    const hours = parameters.timeout_hours === undefined || (parameters.timeout_hours as unknown) === "" ? DEFAULT_APPROVAL_HOURS : Number(parameters.timeout_hours)
    if (!Number.isFinite(hours) || hours <= 0 || hours > MAX_APPROVAL_HOURS) {
      throw new MedusaError(MedusaError.Types.INVALID_DATA, "approval: timeout_hours must be more than 0 and at most 2160 (90 days)")
    }
    const text = (v: unknown) => (v === undefined || v === null || v === "" ? undefined : String(v).slice(0, 2000))
    return {
      resume_at: new Date(Date.now() + hours * 3_600_000),
      pending: {
        kind: "approval",
        title: text(parameters.title) ?? `Approval needed in ${automation.name}`,
        ...(text(parameters.message) ? { message: text(parameters.message) } : {}),
      },
    }
  },
  timeoutResult: (input) => approvalResult(input, "timed_out"),
}
