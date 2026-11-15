import { APPROVAL_REMINDER_EVENT, sendDueReminders } from "../reminders"

const NOW = new Date("2026-11-13T12:00:00Z")
const pending = (extra: Record<string, unknown> = {}) => ({
  kind: "approval",
  title: "Refund #1",
  message: "Check it",
  remind_at: "2026-11-13T11:00:00Z",
  ...extra,
})
const waitingRun = (id: string, p: any, status = "waiting") => ({
  id,
  automation_id: "auto_1",
  status,
  reminder_at: p.remind_at ? new Date(p.remind_at) : null,
  waiting_until: new Date("2026-11-14T12:00:00Z"),
  node_runs: { items: [{ node_id: "a", node_name: "Approve", node_type: "approval", status: "waiting", input: {}, pending: p, started_at: "", finished_at: "" }] },
})

function setup(runs: any[], opts: { notifyFails?: boolean; noModule?: boolean } = {}) {
  const store = new Map(runs.map((r) => [r.id, structuredClone(r)]))
  const events: any[] = []
  const sent: any[] = []
  const errors: string[] = []
  const service = {
    listAutomationRuns: async (filter: any, config: any) => [...store.values()]
      .filter((r) => r.status === "waiting" && r.reminder_at && r.reminder_at <= filter.reminder_at.$lte)
      .sort((a, b) => a.reminder_at - b.reminder_at).slice(0, config.take),
    mutateRun: async (id: string, fn: any) => {
      const { patch, value } = await fn(structuredClone(store.get(id)))
      if (patch) Object.assign(store.get(id), patch)
      return value
    },
    retrieveAutomationRun: async (id: string) => structuredClone(store.get(id)),
    updateAutomationRuns: async (patch: any) => { Object.assign(store.get(patch.id), patch) },
    retrieveAutomation: async () => ({ id: "auto_1", name: "Refunds" }),
  }
  const container = {
    resolve: (key: string) => {
      if (key === "automation") return service
      if (key === "logger") return { error: (m: string) => errors.push(m) }
      if (key === "event_bus") return { emit: async (e: any) => events.push(e) }
      if (key === "notification") {
        if (opts.noModule) throw new Error("no module")
        return { createNotifications: async (p: any) => { if (opts.notifyFails) throw new Error("Could not find a notification provider for channel: email"); sent.push(p); return p.map((_: any, i: number) => ({ id: `n${i}` })) } }
      }
      throw new Error(`unexpected ${key}`)
    },
  } as any
  return { store, events, sent, errors, container }
}

describe("approval reminders", () => {
  it("raises the event once, marks the approval, and emails the people named", async () => {
    const t = setup([waitingRun("r1", pending({ remind_to: ["a@x.com", "b@x.com"] }))])
    expect(await sendDueReminders(t.container, NOW)).toBe(1)
    expect(t.events).toEqual([{ name: APPROVAL_REMINDER_EVENT, data: expect.objectContaining({ run_id: "r1", title: "Refund #1", automation_name: "Refunds", node_id: "a" }) }])
    expect(t.sent[0]).toHaveLength(2)
    expect(t.sent[0][0]).toMatchObject({ to: "a@x.com", channel: "email", content: { subject: "Reminder: Refund #1" } })
    expect(t.store.get("r1").node_runs.items[0].pending.reminded_at).toBe(NOW.toISOString())
    // never twice
    expect(await sendDueReminders(t.container, new Date(NOW.getTime() + 3600_000))).toBe(0)
    expect(t.events).toHaveLength(1)
  })

  it("uses the template when there is one, and without recipients only raises the event", async () => {
    const withTemplate = setup([waitingRun("r1", pending({ remind_to: ["a@x.com"], remind_template: "nudge" }))])
    await sendDueReminders(withTemplate.container, NOW)
    expect(withTemplate.sent[0][0]).toMatchObject({ template: "nudge", data: expect.objectContaining({ title: "Refund #1" }) })
    expect(withTemplate.sent[0][0].content).toBeUndefined()

    const bare = setup([waitingRun("r1", pending())])
    expect(await sendDueReminders(bare.container, NOW)).toBe(1)
    expect(bare.sent).toHaveLength(0)
    expect(bare.events).toHaveLength(1)
  })

  it("waits until it is due, and skips runs that are not waiting or have no reminder", async () => {
    const t = setup([waitingRun("early", pending({ remind_at: "2026-11-13T13:00:00Z" })), waitingRun("none", { kind: "approval", title: "x" }), waitingRun("done", pending(), "success")])
    expect(await sendDueReminders(t.container, NOW)).toBe(0)
    expect(t.events).toHaveLength(0)
  })

  it("keeps the reminder as sent and records why when the email fails", async () => {
    for (const opts of [{ notifyFails: true }, { noModule: true }]) {
      const t = setup([waitingRun("r1", pending({ remind_to: ["a@x.com"] }))], opts)
      expect(await sendDueReminders(t.container, NOW)).toBe(1)
      const saved = t.store.get("r1").node_runs.items[0].pending
      expect(saved.reminded_at).toBeDefined()
      expect(saved.reminder_error).toMatch(/notification/)
      expect(t.events).toHaveLength(1)
      expect(t.errors.length).toBeGreaterThan(0)
    }
  })
})

it("finds due reminders beyond 500 unrelated waits and advances through a backlog", async () => {
  const unrelated = Array.from({ length: 550 }, (_, i) => waitingRun(`wait-${i}`, { kind: "approval", title: "No reminder" }))
  const due = Array.from({ length: 510 }, (_, i) => waitingRun(`due-${i}`, pending()))
  const t = setup([...unrelated, ...due])
  expect(await sendDueReminders(t.container, NOW)).toBe(500)
  expect(await sendDueReminders(t.container, NOW)).toBe(10)
  expect(await sendDueReminders(t.container, NOW)).toBe(0)
  expect(t.events).toHaveLength(510)
})
