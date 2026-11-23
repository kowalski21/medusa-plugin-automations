import { AdminCreateAutomation } from "../../api/admin/automations/validators"
import { buildExpressionContext } from "../../runner/run-node"
import { validateAttachments } from "../../runner/attachments"
import { validateGraph } from "../../runner/validate-graph"
import { evaluateExpression } from "../../expression"
import "../../nodes/index"
import { getNode } from "../../nodes/registry"
import { parseFile } from "./automation-file"
import { SHOWCASE, } from "./showcase-templates"
import { TEMPLATES } from "./templates"

const fileOf = (id: string) => SHOWCASE.find((template) => template.id === id)!.file
const nodeOf = (id: string, nodeId: string) => fileOf(id).graph.nodes.find((node) => node.id === nodeId)!
const param = (id: string, nodeId: string, name: string) => (nodeOf(id, nodeId).parameters as Record<string, unknown>)[name]

/** Evaluates a parameter of a showcase node the way the runner does, with what that node would have received. */
function evaluate(id: string, nodeId: string, name: string, input: unknown, outputsByName: Record<string, unknown> = {}) {
  const file = fileOf(id)
  const context = buildExpressionContext({
    trigger: { type: file.trigger_type, data: {} } as any, automation: { id: "a", name: file.name, variables: file.variables ?? {} },
    runId: "run_1", now: new Date("2026-11-23T08:00:00.000Z"), input, outputsByName,
  })
  return evaluateExpression(param(id, nodeId, name) as string, context)
}

describe("showcase automations", () => {
  it("are ten, in the list of templates, with their own ids", () => {
    expect(SHOWCASE).toHaveLength(10)
    expect(TEMPLATES.slice(-10).map((t) => t.id)).toEqual(SHOWCASE.map((t) => t.id))
    expect(new Set(TEMPLATES.map((t) => t.id)).size).toBe(TEMPLATES.length)
  })

  it.each(SHOWCASE.map((t) => [t.id, t] as const))("%s is a valid automation the server would accept", (_, template) => {
    const parsed = parseFile(JSON.stringify(template.file))
    if (!("file" in parsed)) throw new Error(parsed.error)
    const { file } = parsed
    expect(validateGraph(file.graph, { mode: file.execution_mode, checkParameters: true })).toEqual([])
    expect(validateAttachments(file.graph)).toEqual([])
    const body = AdminCreateAutomation.safeParse({
      name: file.name, trigger_type: file.trigger_type, trigger_event: file.trigger_event, trigger_cron: file.trigger_cron,
      trigger_timezone: file.trigger_timezone, execution_mode: file.execution_mode, graph: file.graph, variables: file.variables,
    })
    expect(body.success).toBe(true)
    for (const node of file.graph.nodes) expect(file.layout?.[node.id]).toBeDefined()
    // every node can be reached from the trigger, or is attached to a node that can
    const reached = new Set(["trigger"])
    for (let changed = true; changed;) {
      changed = false
      for (const { source, target } of file.graph.connections) if (reached.has(source) && !reached.has(target)) { reached.add(target); changed = true }
      for (const { source, target } of file.graph.attachments ?? []) if (reached.has(target) && !reached.has(source)) { reached.add(source); changed = true }
    }
    expect(file.graph.nodes.filter((node) => !reached.has(node.id)).map((node) => node.name)).toEqual([])
    // every node type exists in this install, and every output a connection leaves from is one the node has
    for (const { source, output } of file.graph.connections) {
      const definition = getNode(file.graph.nodes.find((node) => node.id === source)!.type)!
      if (output) expect(definition.outputs ?? ["main"]).toContain(output)
    }
  })

  it("use the durable mode only where something waits, and wait only in durable mode", () => {
    for (const { file } of SHOWCASE) {
      const waits = file.graph.nodes.some((node) => node.type === "wait" || node.type === "approval")
      expect(file.execution_mode === "durable").toBe(waits)
    }
  })

  it("never put a secret in a graph: credentials are named, not given", () => {
    expect(JSON.stringify(SHOWCASE)).not.toMatch(/sk-|password|private_key|secret_access_key/i)
  })

  describe("their expressions", () => {
    it("daily finance export: the day before, from the start of yesterday to the start of today", () => {
      const yesterday = getNode("date_time")!.execute({ parameters: { ...(nodeOf("daily-finance-export", "yesterday").parameters as object), value: "2026-11-23T01:00:00.000Z" }, input: { scheduled: true }, container: {} as any, trigger: { type: "cron", data: null }, automation: { id: "a", name: "A" } } as any) as any
      const input = yesterday.output
      expect(input).toMatchObject({ scheduled: true })
      expect(String(input.yesterday).slice(0, 10)).toBe("2026-11-22")
      expect(evaluate("daily-finance-export", "export", "since", input)).toBe("2026-11-22")
      expect(evaluate("daily-finance-export", "export", "until", input)).toBe("2026-11-23")
      expect(evaluate("daily-finance-export", "export", "filename", input)).toBe("orders-2026-11-22")
    })

    it("VIP tier: only the order that crosses the threshold, counted in the order's own currency", () => {
      const id = "vip-tier-on-spend"
      const order = { order: { currency_code: "usd", totals: { total: 300 } } }
      const customer = (spent: number, extra: unknown[] = []) => ({ customer: { order_summary: { by_currency: [{ currency_code: "eur", total_spent: 5000 }, { currency_code: "usd", total_spent: spent }, ...extra] } } })
      // the Set node's `values` is an object whose `spent` is the expression
      const spentOf = (spent: number) => evaluateExpression((param(id, "spent", "values") as Record<string, string>).spent, buildExpressionContext({
        trigger: { type: "event", data: {} } as any, automation: { id: "a", name: "A", variables: { vip_spend: 1000 } }, runId: "r", now: new Date(), input: customer(spent), outputsByName: { "Find order": order },
      }))
      expect(spentOf(1200)).toBe(1200)
      expect(spentOf(0)).toBe(0)
      const crossed = (spent: number) => evaluate(id, "crossed", "condition", { ...customer(spent), spent }, { "Find order": order })
      expect(crossed(1200)).toBe(true)  // 900 before this order of 300
      expect(crossed(1050)).toBe(true)  // 750 before this order
      expect(crossed(1300)).toBe(false) // exactly 1000 before it: already there
      expect(crossed(1400)).toBe(false) // 1100 before: already VIP
      expect(crossed(800)).toBe(false)  // not there yet
    })

    it("post-purchase follow-up: not for a canceled order or one without an email", () => {
      const ok = (order: object) => evaluate("post-purchase-follow-up", "still_valid", "condition", { order })
      expect(ok({ status: "pending", email: "a@b.co" })).toBe(true)
      expect(ok({ status: "canceled", email: "a@b.co" })).toBe(false)
      expect(ok({ status: "pending", email: null })).toBe(false)
      expect(evaluate("post-purchase-follow-up", "email", "subject", { order: { display_id: 1042 } })).toBe("How is your order #1042?")
    })

    it("high-value order review: the threshold, the prompt, the proposal and the approval text", () => {
      const id = "high-value-order-review"
      const order = (total: number) => ({ order: { id: "o1", totals: { total }, items: [{ title: "Watch" }] } })
      expect(evaluate(id, "big", "condition", order(1000))).toBe(true)
      expect(evaluate(id, "big", "condition", order(999.99))).toBe(false)
      expect(evaluate(id, "agent", "prompt", order(2000))).toContain('"id":"o1"')
      expect(evaluate(id, "proposed", "condition", { proposed_actions: [{ id: "action_1" }] })).toBe(true)
      expect(evaluate(id, "proposed", "condition", { proposed_actions: [] })).toBe(false)
      expect(evaluate(id, "approval", "message", { text: "Looks risky.", proposal_summary: "1. Cancel order o1" })).toBe("Looks risky. Proposed: 1. Cancel order o1")
      expect(param(id, "cancel", "workflow_id")).toBe(param(id, "apply", "allowed_workflows") instanceof Array ? (param(id, "apply", "allowed_workflows") as string[])[0] : null)
    })

    it("daily digest: the prompt carries today's date", () => {
      expect(evaluate("daily-owner-digest", "agent", "prompt", {})).toContain("Today is 2026-11-23.")
      expect(evaluate("daily-owner-digest", "incomplete", "text", { reason: "ran out", text: "partial" })).toBe("It stopped because: ran out. partial")
    })

    it("low-stock alert: counts reservations, and lists what is low", () => {
      const levels = [
        { stocked_quantity: 10, reserved_quantity: 7, location_id: "sloc_1", inventory_item: { sku: "A" } },
        { stocked_quantity: 50, reserved_quantity: 0, location_id: "sloc_1", inventory_item: { sku: "B" } },
        { stocked_quantity: 4, reserved_quantity: 0, location_id: "sloc_2", inventory_item: { sku: "C" } },
      ]
      const filter = getNode("filter")!
      const context = buildExpressionContext({ trigger: { type: "cron", data: {} } as any, automation: { id: "a", name: "A", variables: { threshold: 5 } }, runId: "r", now: new Date(), input: { data: levels }, outputsByName: {} })
      const items = evaluate("low-stock-alert", "low", "items", { data: levels }) as unknown[]
      expect(items).toHaveLength(3)
      const result = filter.execute({
        parameters: { items, condition: param("low-stock-alert", "low", "condition") }, input: { data: levels }, container: {} as any,
        trigger: { type: "cron", data: null }, automation: { id: "a", name: "A" },
        evaluate: (expression: unknown, scope?: Record<string, unknown>) => evaluateExpression(expression as string, { ...context, ...(scope ?? {}) } as any),
      } as any) as any
      const low = result.output
      expect(low.map((l: any) => l.inventory_item.sku)).toEqual(["A", "C"])
      expect(evaluate("low-stock-alert", "any", "condition", low)).toBe(true)
      expect(evaluate("low-stock-alert", "any", "condition", [])).toBe(false)
      expect(evaluate("low-stock-alert", "email", "subject", low)).toBe("2 stock level(s) are running low")
      expect(evaluate("low-stock-alert", "email", "text", low)).toBe("A at sloc_1: 3 available, C at sloc_2: 4 available")
    })

    it("the supplier flows give each run its own import id, and the product apply carries the preview's token", () => {
      for (const [id, nodeId] of [["nightly-supplier-prices", "sync"], ["stock-feed-every-15-minutes", "sync"], ["supplier-products-with-approval", "apply"]] as const) {
        expect(evaluate(id, nodeId, "import_id", {})).toBe("run_1")
      }
      const token = "a".repeat(64)
      expect(evaluate("supplier-products-with-approval", "apply", "preview_token", {}, { "Preview products": { preview_token: token } })).toBe(token)
      expect(evaluate("supplier-products-with-approval", "approval", "message", { changes: [1, 2, 3] })).toBe("3 product change(s) are waiting. Open the run to see each one.")
    })
  })
})
