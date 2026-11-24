import * as React from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
;(globalThis as any).React = React
// the SDK reads build-time globals the browser bundle defines
jest.mock("../lib/sdk", () => ({ sdk: {} }))
const { TriggersEditor, sameTriggers, triggersForSave, triggersProblem } = require("./triggers-editor") as typeof import("./triggers-editor")

const automation: any = { id: "auto_1", name: "A", trigger_type: "manual", execution_mode: "simple", is_active: false, graph: { nodes: [], connections: [] }, triggers: [], metadata: {} }
const event = { id: "t1", type: "event", event: "order.placed", filter: "$json.total > 100" } as const
const cron = { id: "t2", type: "cron", cron: "0 9 * * *", timezone: "UTC", next_run_at: "2026-11-25T09:00:00Z" } as const

describe("TriggersEditor", () => {
  it("offers to add each kind of trigger when there are none", () => {
    const html = renderToStaticMarkup(<TriggersEditor automation={automation} triggers={[]} onChange={() => undefined} />)
    expect(html).toContain("Starts when")
    expect(html).toContain("Add event")
    expect(html).toContain("Add schedule")
    expect(html).toContain("Add webhook")
    expect(html).toContain("with none it is manual only")
  })

  it("shows a card for each trigger that can be removed, and stops offering a second webhook", () => {
    const html = renderToStaticMarkup(
      <QueryClientProvider client={new QueryClient()}>
        <TriggersEditor automation={automation} triggers={[event as any, cron as any, { id: "t3", type: "webhook" }]} onChange={() => undefined} />
      </QueryClientProvider>
    )
    expect(html).toContain('value="order.placed"')
    expect(html).toContain("Schedule")
    expect(html).toContain("Webhook")
    expect(html.match(/>Remove</g)).toHaveLength(3)
    expect(html).toMatch(/<button[^>]*disabled[^>]*>[^<]*Add webhook/)
  })
})

describe("trigger helpers", () => {
  it("says what is missing before they can be saved", () => {
    expect(triggersProblem([])).toBeNull()
    expect(triggersProblem([event as any, cron as any])).toBeNull()
    expect(triggersProblem([{ id: "x", type: "event", event: "  " }])).toBe("Enter the event name.")
    expect(triggersProblem([{ id: "x", type: "cron", cron: "", timezone: "UTC" }])).toBe("Enter a schedule.")
  })

  it("compares what starts the automation, not the schedule's next time", () => {
    expect(sameTriggers([event as any, cron as any], [event as any, { ...cron, next_run_at: "later" } as any])).toBe(true)
    expect(sameTriggers([event as any], [{ ...event, filter: "" } as any])).toBe(false)
    expect(sameTriggers([event as any], [])).toBe(false)
  })

  it("sends triggers without the schedule's next time, and keeps their ids", () => {
    expect(triggersForSave([cron as any])).toEqual([{ id: "t2", type: "cron", cron: "0 9 * * *", timezone: "UTC" }])
  })
})
