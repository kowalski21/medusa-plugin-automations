import { scheduleTriggers } from "../scheduling/cron"
import { triggersFromBody, triggerProblems } from "../api/admin/automations/helpers"
import {
  cleanTriggers,
  columnsFor,
  describeTriggers,
  filterExpression,
  triggerFromColumns,
  triggersOf,
  type TriggerConfig,
} from "../triggers"
import { eventFilterVerdict } from "../triggers-runtime"

describe("triggers of an automation", () => {
  it("reads a row saved before triggers were a list from its columns", () => {
    expect(triggersOf({ trigger_type: "event", trigger_event: "order.placed" })).toEqual([
      { id: "trg_event", type: "event", event: "order.placed" },
    ])
    expect(triggersOf({ trigger_type: "manual" })).toEqual([])
    expect(triggersOf({ trigger_type: "event", trigger_event: "x", triggers: [] })).toEqual([])
  })

  it("mirrors the first trigger into the columns", () => {
    const list: TriggerConfig[] = [
      { id: "a", type: "cron", cron: "0 9 * * *", timezone: "Europe/Berlin" },
      { id: "b", type: "event", event: "order.placed" },
    ]
    expect(columnsFor(list)).toEqual({ trigger_type: "cron", trigger_event: null, trigger_cron: "0 9 * * *", trigger_timezone: "Europe/Berlin" })
    expect(columnsFor([])).toMatchObject({ trigger_type: "manual" })
  })

  it("describes several triggers briefly", () => {
    expect(describeTriggers({ triggers: [] })).toBe("manual")
    expect(describeTriggers({ triggers: [{ id: "a", type: "event", event: "order.placed" }, { id: "b", type: "webhook" }] })).toBe("order.placed +1")
  })

  it("gives ids to triggers that have none and keeps the filter only when there is one", () => {
    const [a, b] = cleanTriggers([
      { type: "event", event: " order.placed ", filter: "  " } as any,
      { id: "x", type: "event", event: "e", filter: " $json.a " },
    ])
    expect(a.id).toMatch(/^trg_/)
    expect(a).toEqual({ id: a.id, type: "event", event: "order.placed" })
    expect(b).toMatchObject({ id: "x", filter: "$json.a" })
  })
})

describe("what a request says about triggers", () => {
  it("takes the list as it is", () => {
    const list = triggersFromBody({ triggers: [{ type: "webhook" } as any] })!
    expect(list).toHaveLength(1)
    expect(list[0].type).toBe("webhook")
  })

  it("does not touch the triggers when the request does not mention them", () => {
    expect(triggersFromBody({}, { trigger_type: "webhook" })).toBeUndefined()
  })

  it("a single trigger_* field set replaces the list, but keeps an event filter", () => {
    const existing = { triggers: [{ id: "e1", type: "event", event: "order.placed", filter: "$json.total > 100" }] }
    const [t] = triggersFromBody({ trigger_event: "order.updated" }, existing)!
    expect(t).toMatchObject({ id: "e1", event: "order.updated", filter: "$json.total > 100" })
    expect(triggersFromBody({ trigger_type: "manual" }, existing)).toEqual([])
    expect(triggersFromBody({ trigger_type: "cron", trigger_cron: "* * * * *" })![0]).toMatchObject({ type: "cron", cron: "* * * * *" })
  })
})

describe("trigger problems", () => {
  const ok: TriggerConfig[] = [
    { id: "a", type: "event", event: "order.placed", filter: "$json.total > 100" },
    { id: "b", type: "cron", cron: "0 9 * * *", timezone: "UTC" },
    { id: "c", type: "webhook" },
  ]
  it("accepts an event, a schedule and a webhook together", () => {
    expect(triggerProblems(ok)).toEqual([])
  })

  it("says what is wrong", () => {
    expect(triggerProblems([...ok, { id: "d", type: "webhook" }]).join()).toMatch(/one webhook trigger/)
    expect(triggerProblems([{ id: "a", type: "event", event: "" }]).join()).toMatch(/needs an event name/)
    expect(triggerProblems([{ id: "a", type: "cron", cron: "nope" }]).join()).toMatch(/triggers\[0\]/)
    expect(triggerProblems([{ id: "a", type: "event", event: "e", filter: "{{ $json.a >" }]).join()).toMatch(/filter/)
    expect(triggerProblems([{ id: "a", type: "webhook" }, { id: "a", type: "event", event: "e" }]).join()).toMatch(/used twice/)
  })
})

describe("schedules of several cron triggers", () => {
  const from = new Date("2026-01-01T10:00:30Z")
  const list: TriggerConfig[] = [
    { id: "daily", type: "cron", cron: "0 12 * * *", timezone: "UTC" },
    { id: "hourly", type: "cron", cron: "0 * * * *", timezone: "UTC" },
    { id: "evt", type: "event", event: "e" },
  ]

  it("gives each its own time, and the automation the earliest", () => {
    const result = scheduleTriggers(list, true, [], from)
    expect(result.triggers.map((t) => (t.type === "cron" ? t.next_run_at : undefined))).toEqual([
      "2026-01-01T12:00:00.000Z",
      "2026-01-01T11:00:00.000Z",
      undefined,
    ])
    expect(result.next_run_at?.toISOString()).toBe("2026-01-01T11:00:00.000Z")
  })

  it("has no times while inactive", () => {
    const result = scheduleTriggers(list, false, [], from)
    expect(result.next_run_at).toBeNull()
  })

  it("keeps a time when the schedule is unchanged and recalculates when it is not", () => {
    const first = scheduleTriggers(list, true, [], from).triggers
    const later = new Date("2026-01-01T10:45:00Z")
    const same = scheduleTriggers(list, true, first, later)
    expect(same.triggers[1]).toMatchObject({ next_run_at: "2026-01-01T11:00:00.000Z" })
    const edited = scheduleTriggers([{ ...list[0], cron: "0 13 * * *" } as TriggerConfig, list[1]], true, first, later)
    expect(edited.triggers[0]).toMatchObject({ next_run_at: "2026-01-01T13:00:00.000Z" })
    expect(edited.triggers[1]).toMatchObject({ next_run_at: "2026-01-01T11:00:00.000Z" })
  })
})

describe("event filters", () => {
  it("accepts a bare condition, a template and an expression", () => {
    expect(filterExpression("$json.total > 100")).toBe("={{ $json.total > 100 }}")
    expect(filterExpression("{{ $json.total > 100 }}")).toBe("={{ $json.total > 100 }}")
    expect(filterExpression("={{ $json.total > 100 }}")).toBe("={{ $json.total > 100 }}")
  })

  it("passes or stops an event by its data and name", () => {
    const run = (filter: string, data: unknown, name = "order.placed") => eventFilterVerdict(filter, { name, data })
    expect(run("$json.total > 100", { total: 250 }).pass).toBe(true)
    expect(run("$json.total > 100", { total: 50 }).pass).toBe(false)
    expect(run("$trigger.name == 'order.placed' && $json.currency == 'eur'", { currency: "eur" }).pass).toBe(true)
  })

  it("does not pass a filter that cannot be evaluated, and says why", () => {
    const verdict = eventFilterVerdict("$('Nothing').json.a", { name: "e", data: {} })
    expect(verdict.pass).toBe(false)
    expect(verdict.error).toMatch(/has not run yet/)
  })
})

describe("triggerFromColumns", () => {
  it("is empty for a manual automation", () => {
    expect(triggerFromColumns({ trigger_type: "manual" })).toEqual([])
  })
})
