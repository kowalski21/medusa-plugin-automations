import { randomBytes } from "node:crypto"
import { MedusaError } from "@medusajs/framework/utils"
import { validateGraph } from "../../../runner"
import { cronProblem } from "../../../scheduling/cron"
import {
  AutomationExecutionMode,
  AutomationGraph,
  AutomationTriggerType,
} from "../../../types"

export const DEFAULT_GRAPH: AutomationGraph = {
  nodes: [{ id: "trigger", name: "Trigger", type: "trigger" }],
  connections: [],
}

export function generateWebhookToken(): string {
  return randomBytes(24).toString("hex")
}

/** Throws a 400 when the automation could not run as configured. */
export function assertValidAutomation(automation: {
  graph: AutomationGraph
  trigger_type: AutomationTriggerType
  trigger_event?: string | null
  trigger_cron?: string | null
  trigger_timezone?: string | null
  execution_mode?: AutomationExecutionMode
}): void {
  const problems = validateGraph(automation.graph, {
    mode: automation.execution_mode ?? "simple",
  })

  if (automation.trigger_type === "event" && !automation.trigger_event) {
    problems.push("trigger_event is required when trigger_type is event")
  }

  if (automation.trigger_type === "cron") {
    const problem = cronProblem(automation.trigger_cron, automation.trigger_timezone)
    if (problem) problems.push(problem)
  }

  if (problems.length) {
    throw new MedusaError(MedusaError.Types.INVALID_DATA, problems.join("; "))
  }
}

/** Throws a 400 unless the failure handler is another automation that exists. */
export async function assertValidErrorHandler(
  service: { retrieveAutomation(id: string): Promise<unknown> },
  handlerId: string | null | undefined,
  selfId?: string
): Promise<void> {
  if (!handlerId) return
  if (handlerId === selfId) {
    throw new MedusaError(MedusaError.Types.INVALID_DATA, "error_automation_id: an automation cannot handle its own failures")
  }
  const found = await service.retrieveAutomation(handlerId).catch(() => null)
  if (!found) {
    throw new MedusaError(MedusaError.Types.INVALID_DATA, `error_automation_id: automation ${handlerId} does not exist`)
  }
}

export function parsePagination(query: Record<string, unknown>): {
  skip: number
  take: number
} {
  const limit = Number(query.limit)
  const offset = Number(query.offset)

  return {
    take: Number.isInteger(limit) && limit > 0 ? Math.min(limit, 100) : 20,
    skip: Number.isInteger(offset) && offset > 0 ? offset : 0,
  }
}

const TRIGGER_TYPES = ["manual", "event", "webhook", "cron"]

/**
 * List filters from the query string: `q` matches name or description,
 * `trigger_type` is manual, event, webhook or cron, `status` is active or inactive.
 * Values that are not understood are ignored.
 */
export function parseFilters(query: Record<string, unknown>): Record<string, unknown> {
  const filters: Record<string, unknown> = {}
  const text = (value: unknown) => (typeof value === "string" ? value.trim() : "")

  const q = text(query.q)
  if (q) {
    // % and _ in the search text are matched literally
    const pattern = `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`
    filters.$or = [{ name: { $ilike: pattern } }, { description: { $ilike: pattern } }]
  }

  const trigger = text(query.trigger_type)
  if (TRIGGER_TYPES.includes(trigger)) {
    filters.trigger_type = trigger
  }

  const status = text(query.status)
  if (status === "active" || status === "inactive") {
    filters.is_active = status === "active"
  }

  return filters
}
