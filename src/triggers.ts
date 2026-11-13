/**
 * An automation can start in several ways at once: on events, on schedules
 * and from a webhook. Each way is a trigger. Running it by hand (the Test run
 * button, `POST .../run`) always works and is not a trigger.
 *
 * `triggers` is the list that counts. The columns `trigger_type`,
 * `trigger_event`, `trigger_cron` and `trigger_timezone` mirror the first
 * trigger, so lists, filters and older clients keep working.
 */
export type EventTrigger = {
  id: string
  type: "event"
  event: string
  /**
   * Starts the automation only when this is true. An expression over the event:
   * `$json` is the event data, `$trigger.name` its name. `{{ $json.total > 100 }}`
   * and `$json.total > 100` mean the same.
   */
  filter?: string | null
}

export type CronTrigger = {
  id: string
  type: "cron"
  cron: string
  timezone?: string | null
  /** When it fires next; set while the automation is active. */
  next_run_at?: string | null
}

/**
 * The URL is the automation's own; there can be one webhook trigger.
 * `respond` is what the caller gets: the run id at once (default), or what a
 * Respond to webhook node in the automation sets.
 */
export type WebhookTrigger = { id: string; type: "webhook"; respond?: "immediately" | "from_node" }

export type TriggerConfig = EventTrigger | CronTrigger | WebhookTrigger

export const MAX_TRIGGERS = 12

type Legacy = {
  trigger_type?: string | null
  trigger_event?: string | null
  trigger_cron?: string | null
  trigger_timezone?: string | null
  next_run_at?: Date | string | null
}

export type WithTriggers = Legacy & { triggers?: unknown }

const iso = (value: Date | string | null | undefined) =>
  value ? new Date(value).toISOString() : null

export const newTriggerId = () => `trg_${Math.random().toString(36).slice(2, 10)}`

/** The single trigger that the legacy columns describe. */
export function triggerFromColumns(a: Legacy): TriggerConfig[] {
  switch (a.trigger_type) {
    case "event":
      return [{ id: "trg_event", type: "event", event: a.trigger_event ?? "" }]
    case "cron":
      return [
        {
          id: "trg_cron",
          type: "cron",
          cron: a.trigger_cron ?? "",
          timezone: a.trigger_timezone ?? null,
          next_run_at: iso(a.next_run_at),
        },
      ]
    case "webhook":
      return [{ id: "trg_webhook", type: "webhook" }]
    default:
      return []
  }
}

/** The triggers of an automation, whether it was saved with `triggers` or only with the columns. */
export function triggersOf(a: WithTriggers): TriggerConfig[] {
  return Array.isArray(a.triggers) ? (a.triggers as TriggerConfig[]) : triggerFromColumns(a)
}

/** What the legacy columns say for a list of triggers: those of the first. */
export function columnsFor(triggers: TriggerConfig[]): {
  trigger_type: "manual" | "event" | "webhook" | "cron"
  trigger_event: string | null
  trigger_cron: string | null
  trigger_timezone: string | null
} {
  const first = triggers[0]
  return {
    trigger_type: first?.type ?? "manual",
    trigger_event: first?.type === "event" ? first.event : null,
    trigger_cron: first?.type === "cron" ? first.cron : null,
    trigger_timezone: first?.type === "cron" ? first.timezone ?? null : null,
  }
}

/** Gives every trigger an id and drops what does not belong to its type. */
export function cleanTriggers(triggers: TriggerConfig[]): TriggerConfig[] {
  const used = new Set<string>()
  return triggers.map((t) => {
    let id = t.id && !used.has(t.id) ? t.id : newTriggerId()
    used.add(id)
    if (t.type === "event") {
      const filter = typeof t.filter === "string" ? t.filter.trim() : ""
      return { id, type: "event", event: t.event.trim(), ...(filter ? { filter } : {}) }
    }
    if (t.type === "cron") {
      return {
        id,
        type: "cron",
        cron: t.cron.trim(),
        timezone: t.timezone?.trim() || null,
        next_run_at: t.next_run_at ?? null,
      }
    }
    return { id, type: "webhook", ...(t.respond === "from_node" ? { respond: "from_node" as const } : {}) }
  })
}

/** A filter as an expression: `$json.total > 100`, `{{ $json.total > 100 }}` and `=…` are all accepted. */
export function filterExpression(filter: string): string {
  const text = filter.trim()
  if (text.startsWith("=")) return text
  return text.includes("{{") ? `=${text}` : `={{ ${text} }}`
}

/** A short description for lists and the trigger tile. */
export function describeTriggers(a: WithTriggers): string {
  const triggers = triggersOf(a)
  if (!triggers.length) return "manual"
  const text = (t: TriggerConfig) =>
    t.type === "event" ? t.event || "event" : t.type === "cron" ? `cron ${t.cron}` : "webhook"
  return triggers.length === 1 ? text(triggers[0]) : `${text(triggers[0])} +${triggers.length - 1}`
}
