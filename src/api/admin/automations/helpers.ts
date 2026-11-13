import { randomBytes } from "node:crypto"
import { MedusaError } from "@medusajs/framework/utils"
import { validateGraph } from "../../../runner"
import { checkExpression } from "../../../expression"
import { cronProblem } from "../../../scheduling/cron"
import {
  MAX_TRIGGERS,
  cleanTriggers,
  columnsFor,
  filterExpression,
  triggerFromColumns,
  triggersOf,
  type TriggerConfig,
  type WithTriggers,
} from "../../../triggers"
import {
  AutomationExecutionMode,
  AutomationGraph,
} from "../../../types"

export const DEFAULT_GRAPH: AutomationGraph = {
  nodes: [{ id: "trigger", name: "Trigger", type: "trigger" }],
  connections: [],
}

export function generateWebhookToken(): string {
  return randomBytes(24).toString("hex")
}

/** What is wrong with a list of triggers, one message per problem. */
export function triggerProblems(triggers: TriggerConfig[]): string[] {
  const problems: string[] = []
  if (triggers.length > MAX_TRIGGERS) problems.push(`triggers: at most ${MAX_TRIGGERS} are allowed`)
  if (triggers.filter((t) => t.type === "webhook").length > 1) {
    problems.push("triggers: an automation has one webhook URL, so it can have one webhook trigger")
  }
  const ids = new Set<string>()
  triggers.forEach((trigger, index) => {
    const at = `triggers[${index}]`
    if (trigger.id) {
      if (ids.has(trigger.id)) problems.push(`${at}: the id "${trigger.id}" is used twice`)
      ids.add(trigger.id)
    }
    if (trigger.type === "event") {
      if (!trigger.event?.trim()) problems.push(`${at}: an event trigger needs an event name`)
      if (trigger.filter?.trim()) {
        const problem = checkExpression(filterExpression(trigger.filter))
        if (problem) problems.push(`${at}.filter: ${problem}`)
      }
    } else if (trigger.type === "cron") {
      const problem = cronProblem(trigger.cron, trigger.timezone)
      if (problem) problems.push(`${at}: ${problem}`)
    }
  })
  return problems
}

/** Throws a 400 when the automation could not run as configured. */
export function assertValidAutomation(automation: {
  graph: AutomationGraph
  triggers: TriggerConfig[]
  execution_mode?: AutomationExecutionMode
}): void {
  const problems = [
    ...validateGraph(automation.graph, { mode: automation.execution_mode ?? "simple" }),
    ...triggerProblems(automation.triggers),
  ]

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

const RUN_STATUSES = ["running", "waiting", "success", "failed", "canceled"]

const asDate = (value: unknown): Date | null => {
  if (typeof value !== "string" || !value.trim()) return null
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? null : date
}

/**
 * Run list filters from the query string: `status` is running, waiting,
 * success or failed; `from` and `to` bound when the run started (ISO dates or
 * times); `automation_id` limits it to one automation. `q` is matched
 * separately because it needs the names of automations (see `runSearch`).
 * Values that are not understood are ignored.
 */
export function parseRunFilters(query: Record<string, unknown>): Record<string, unknown> {
  const filters: Record<string, unknown> = {}
  const text = (value: unknown) => (typeof value === "string" ? value.trim() : "")

  const status = text(query.status)
  if (RUN_STATUSES.includes(status)) filters.status = status

  const automationId = text(query.automation_id)
  if (automationId) filters.automation_id = automationId

  const from = asDate(query.from)
  const to = asDate(query.to)
  if (from || to) {
    filters.created_at = { ...(from ? { $gte: from } : {}), ...(to ? { $lte: to } : {}) }
  }
  return filters
}

/** The text pattern for a search, with `%`, `_` and `\` matched literally. */
export const searchPattern = (q: string) => `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`

type TriggerBody = {
  triggers?: unknown[]
  trigger_type?: string
  trigger_event?: string | null
  trigger_cron?: string | null
  trigger_timezone?: string | null
}

/**
 * The triggers a request asks for, or undefined when it does not touch them.
 * `triggers` is the list itself. The single `trigger_*` fields describe one
 * trigger and replace the list; when the automation already has exactly one
 * trigger of that kind its other settings (an event filter) are kept.
 */
export function triggersFromBody(body: TriggerBody, existing?: WithTriggers): TriggerConfig[] | undefined {
  if (body.triggers !== undefined) return cleanTriggers(body.triggers as TriggerConfig[])

  const touched = ["trigger_type", "trigger_event", "trigger_cron", "trigger_timezone"].some(
    (key) => (body as Record<string, unknown>)[key] !== undefined
  )
  if (!touched) return undefined

  const before = existing ? triggersOf(existing) : []
  const base = existing ? columnsFor(before) : { trigger_type: "manual", trigger_event: null, trigger_cron: null, trigger_timezone: null }
  const merged = {
    trigger_type: body.trigger_type ?? base.trigger_type,
    trigger_event: body.trigger_event === undefined ? base.trigger_event : body.trigger_event,
    trigger_cron: body.trigger_cron === undefined ? base.trigger_cron : body.trigger_cron,
    trigger_timezone: body.trigger_timezone === undefined ? base.trigger_timezone : body.trigger_timezone,
  }
  const [next] = triggerFromColumns(merged)
  if (!next) return []
  const same = before.length === 1 && before[0].type === next.type ? before[0] : undefined
  return cleanTriggers([same ? { ...same, ...next, id: same.id, ...(next.type === "event" && same.type === "event" && same.filter ? { filter: same.filter } : {}) } as TriggerConfig : next])
}
