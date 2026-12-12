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
function evaluate(id: string, nodeId: string, name: string, input: unknown, outputsByName: Record<string, unknown> = {}, triggerData: unknown = {}) {
  const file = fileOf(id)
  const context = buildExpressionContext({
    trigger: { type: file.trigger_type, data: triggerData } as any, automation: { id: "a", name: file.name, variables: file.variables ?? {} },
    runId: "run_1", now: new Date("2026-11-23T08:00:00.000Z"), input, outputsByName,
  })
  return evaluateExpression(param(id, nodeId, name) as string, context)
}

describe("showcase automations", () => {
  it("are twelve, in the list of templates, with their own ids", () => {
    expect(SHOWCASE).toHaveLength(12)
    expect(TEMPLATES.slice(-12).map((t) => t.id)).toEqual(SHOWCASE.map((t) => t.id))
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

    describe("review request after delivery", () => {
      const id = "review-request-after-delivery"
      const order = (extra: object = {}) => ({ id: "order_1", status: "pending", email: "a@b.co", customer_id: "cus_1", metadata: {}, items: [{ title: "Watch" }, { title: "Strap" }], returns: [], customer: { metadata: {} }, ...extra })
      const found = (o: object, cutoff = "2026-08-25T08:00:00.000Z", fulfillmentId = "ful_1") => ({ data: [{ id: fulfillmentId, order: o }], count: 1, cutoff })

      it("starts from a delivered fulfillment, unless the staff chose no notification", () => {
        expect(fileOf(id).trigger_event).toBe("delivery.created")
        expect(evaluate(id, "has_id", "condition", { id: "ful_1" })).toBe(true)
        expect(evaluate(id, "has_id", "condition", { id: "ful_1", no_notification: false })).toBe(true)
        expect(evaluate(id, "has_id", "condition", { id: "ful_1", no_notification: true })).toBe(false)
        expect(evaluate(id, "has_id", "condition", {})).toBe(false)
        expect(evaluate(id, "has_id", "condition", { id: "" })).toBe(false)
      })

      it("waits the variable number of days, and the cutoff is that many days before now", () => {
        expect(evaluate(id, "wait", "seconds", { id: "ful_1" })).toBe(7 * 86400)
        const amount = evaluate(id, "cutoff", "amount", {}) as number
        expect(amount).toBe(90)
        const result = getNode("date_time")!.execute({ parameters: { ...(nodeOf(id, "cutoff").parameters as object), amount, value: "2026-11-25T08:00:00.000Z" }, input: { data: [] }, container: {} as any, trigger: { type: "event", data: {} }, automation: { id: "a", name: "A" } } as any) as any
        expect(result.output.cutoff).toBe("2026-08-27T08:00:00.000Z")
        expect(result.output.data).toEqual([])
      })

      it("never acts on a lookup that did not return exactly the delivered fulfillment", () => {
        const trigger = { id: "ful_1" }
        const one = (input: unknown) => evaluate(id, "one", "condition", input, {}, trigger)
        expect(one(found(order()))).toBe(true)
        expect(one({ data: [], count: 0 })).toBe(false)
        expect(one(found(order(), undefined, "ful_OTHER"))).toBe(false) // a dropped filter would return someone else's
        expect(one({ data: [{ id: "ful_1", order: order() }, { id: "ful_2", order: order() }], count: 2 })).toBe(false)
        expect(one({ data: [{ id: "ful_1", order: null }], count: 1 })).toBe(false)
      })

      it("skips canceled orders, orders without an email, and orders with a return", () => {
        const good = (o: object) => evaluate(id, "good", "condition", found(o))
        expect(good(order())).toBe(true)
        expect(good(order({ status: "canceled" }))).toBe(false)
        expect(good(order({ email: null }))).toBe(false)
        expect(good(order({ returns: [{ id: "ret_1" }] }))).toBe(false)
        expect(good(order({ returns: undefined }))).toBe(true)
      })

      it("asks once per order, and a customer again only after the cutoff", () => {
        const fresh = (o: object) => evaluate(id, "fresh", "condition", found(o))
        expect(fresh(order())).toBe(true)
        expect(fresh(order({ customer: undefined, customer_id: null }))).toBe(true) // a guest
        expect(fresh(order({ metadata: { review_asked_at: "2026-11-20T00:00:00.000Z" } }))).toBe(false)
        expect(fresh(order({ customer: { metadata: { review_asked_at: "2026-11-01T00:00:00.000Z" } } }))).toBe(false) // asked 24 days ago
        expect(fresh(order({ customer: { metadata: { review_asked_at: "2026-08-01T00:00:00.000Z" } } }))).toBe(true) // asked before the cutoff
      })

      it("writes the email with the products and the review link, and remembers who was asked", () => {
        const input = found(order())
        expect(evaluate(id, "email", "to", input)).toBe("a@b.co")
        expect(evaluate(id, "email", "idempotency_key", input)).toBe("review:order_1")
        expect(evaluate(id, "email", "subject", input)).toBe("How was your order from Our store?")
        const text = String(evaluate(id, "email", "text", input))
        expect(text).toContain("Watch, Strap")
        expect(text).toContain("https://example.com/reviews/replace-me")
        const earlier = { "Find the delivered order": found(order()) }
        expect(evaluate(id, "tag_order", "id", {}, earlier)).toBe("order_1")
        expect(evaluate(id, "has_customer", "condition", {}, earlier)).toBe(true)
        expect(evaluate(id, "has_customer", "condition", {}, { "Find the delivered order": found(order({ customer_id: null })) })).toBe(false)
        expect(evaluate(id, "tag_customer", "id", {}, earlier)).toBe("cus_1")
        const stamped = evaluateExpression((param(id, "tag_customer", "values") as Record<string, string>).review_asked_at, buildExpressionContext({
          trigger: { type: "event", data: {} } as any, automation: { id: "a", name: "A", variables: {} }, runId: "r", now: new Date("2026-11-25T08:00:00.000Z"), input: {}, outputsByName: earlier,
        }))
        expect(stamped).toBe("2026-11-25T08:00:00.000Z")
      })
    })

    describe("low-stock alert, once per drop", () => {
      const id = "low-stock-alert-once"
      const levels = (...pairs: [number, number][]) => pairs.map(([stocked_quantity, reserved_quantity]) => ({ stocked_quantity, reserved_quantity }))
      const itemFound = (lv: [number, number][], metadata: object = {}) => ({ data: [{ id: "iitem_1", sku: "SKU-1", title: "Shirt", metadata, location_levels: levels(...lv) }], count: 1 })
      const stockOf = (input: object) => {
        const values = param(id, "stock", "values") as Record<string, string>
        const context = buildExpressionContext({ trigger: { type: "event", data: {} } as any, automation: { id: "a", name: "A", variables: fileOf(id).variables }, runId: "r", now: new Date(), input, outputsByName: {} })
        return { ...input, available: evaluateExpression(values.available, context), reported: evaluateExpression(values.reported, context) } as any
      }

      it("is event-driven, and keeps the input of the set node", () => {
        expect(fileOf(id).trigger_event).toBe("inventory-level.updated")
        expect(fileOf(id).execution_mode).toBe("simple")
        expect(param(id, "stock", "keep_input")).toBe(true)
      })

      it("never acts on a lookup that did not return exactly the changed level and its item", () => {
        expect(evaluate(id, "has_id", "condition", { id: "ilev_1" })).toBe(true)
        expect(evaluate(id, "has_id", "condition", {})).toBe(false)
        const ok = (input: unknown) => evaluate(id, "level_ok", "condition", input, {}, { id: "ilev_1" })
        expect(ok({ data: [{ id: "ilev_1", inventory_item_id: "iitem_1" }] })).toBe(true)
        expect(ok({ data: [{ id: "ilev_OTHER", inventory_item_id: "iitem_1" }] })).toBe(false) // a dropped filter returns someone else's
        expect(ok({ data: [{ id: "ilev_1", inventory_item_id: "" }] })).toBe(false)           // would drop the next filter
        expect(ok({ data: [{ id: "ilev_1", inventory_item_id: null }] })).toBe(false)
        expect(ok({ data: [] })).toBe(false)
        const earlier = { "Find the stock level": { data: [{ id: "ilev_1", inventory_item_id: "iitem_1" }] } }
        expect(evaluate(id, "item_ok", "condition", itemFound([[5, 0]]), earlier)).toBe(true)
        expect(evaluate(id, "item_ok", "condition", { data: [{ id: "iitem_OTHER" }] }, earlier)).toBe(false)
        expect(evaluate(id, "item_ok", "condition", { data: [] }, earlier)).toBe(false)
      })

      it("adds up what is available across locations, reservations counted", () => {
        expect(stockOf(itemFound([[10, 7], [4, 0]])).available).toBe(7)
        expect(stockOf(itemFound([[3, 5]])).available).toBe(-2)
        expect(stockOf(itemFound([])).available).toBe(0)
        expect(stockOf(itemFound([[1, 0]])).reported).toBe(false)
        expect(stockOf(itemFound([[1, 0]], { low_stock_alerted_at: "2026-11-24T08:00:00.000Z" })).reported).toBe(true)
        expect(stockOf(itemFound([[1, 0]], { other: 1 })).reported).toBe(false)
      })

      it("alerts once on the way down, and rearms only when stock is back above the recovery level", () => {
        const low = (available: number, reported: boolean) => evaluate(id, "went_low", "condition", { available, reported })
        const back = (available: number, reported: boolean) => evaluate(id, "recovered", "condition", { available, reported })
        expect(low(4, false)).toBe(true)    // newly below 5
        expect(low(0, false)).toBe(true)
        expect(low(4, true)).toBe(false)    // already reported: no repeat
        expect(low(5, false)).toBe(false)   // at the threshold is not below it
        expect(low(50, false)).toBe(false)
        expect(back(10, true)).toBe(true)   // recovered, so forget
        expect(back(9, true)).toBe(false)   // hovering between 5 and 10: stay quiet
        expect(back(12, false)).toBe(false) // nothing to forget
      })

      it("says what is low, and says out of stock when nothing is left", () => {
        const input = (available: number) => ({ ...itemFound([[available, 0]]), available })
        expect(evaluate(id, "email", "to", input(3))).toBe("purchasing@example.com")
        expect(evaluate(id, "email", "subject", input(3))).toBe("SKU-1 is running low")
        expect(evaluate(id, "email", "subject", input(0))).toBe("SKU-1 is out of stock")
        expect(evaluate(id, "email", "text", input(3))).toBe("SKU-1: 3 available across all locations. You will not be told again until it is back above 10.")
        const noSku = { data: [{ id: "iitem_9", sku: null, title: "Hat", metadata: {} }], available: 2 }
        expect(evaluate(id, "email", "subject", noSku)).toBe("Hat is running low")
      })

      it("marks and unmarks the item itself, in its metadata", () => {
        expect(param(id, "tag", "entity")).toBe("inventory_item")
        expect(param(id, "untag", "entity")).toBe("inventory_item")
        expect(evaluate(id, "tag", "id", {}, { "Add up what is available": itemFound([[1, 0]]) })).toBe("iitem_1")
        expect(evaluate(id, "untag", "id", itemFound([[20, 0]]))).toBe("iitem_1")
        expect(param(id, "untag", "values")).toMatchObject({ low_stock_alerted_at: null })
        const first = itemFound([[1, 0]])
        const next = itemFound([[1, 0]], { low_stock_cycle: "last-alert" })
        expect(evaluate(id, "email", "idempotency_key", first)).toBe("stock:iitem_1:initial")
        expect(evaluate(id, "email", "idempotency_key", next)).toBe("stock:iitem_1:last-alert")
      })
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

    it("low-stock alert: out of stock is its own list, and nothing is in both", () => {
      const id = "low-stock-alert"
      const at = (stocked: number, reserved: number, sku: string) => ({ stocked_quantity: stocked, reserved_quantity: reserved, location_id: "sloc_1", inventory_item: { sku } })
      const levels = [at(10, 7, "LOW"), at(50, 0, "FINE"), at(5, 5, "ZERO"), at(0, 0, "EMPTY"), at(3, 5, "OVERSOLD"), at(5, 0, "EDGE")]
      const run = (nodeId: string, vars: Record<string, unknown> = { threshold: 5 }) => {
        const context = buildExpressionContext({ trigger: { type: "cron", data: {} } as any, automation: { id: "a", name: "A", variables: vars }, runId: "r", now: new Date(), input: { data: levels }, outputsByName: {} })
        const result = getNode("filter")!.execute({
          parameters: { items: levels, condition: param(id, nodeId, "condition") }, input: { data: levels }, container: {} as any,
          trigger: { type: "cron", data: null }, automation: { id: "a", name: "A" },
          evaluate: (expression: unknown, scope?: Record<string, unknown>) => evaluateExpression(expression as string, { ...context, ...(scope ?? {}) } as any),
        } as any) as any
        return result.output.map((l: any) => l.inventory_item.sku)
      }
      expect(run("out")).toEqual(["ZERO", "EMPTY", "OVERSOLD"])
      expect(run("low")).toEqual(["LOW"])      // EDGE is exactly at the threshold: not below it
      expect(run("low", { threshold: 6 })).toEqual(["LOW", "EDGE"])
      const out = run("out")
      expect(run("low").filter((sku: string) => out.includes(sku))).toEqual([])
      const outLevels = levels.filter((l) => out.includes(l.inventory_item.sku))
      expect(evaluate(id, "any_out", "condition", outLevels)).toBe(true)
      expect(evaluate(id, "any_out", "condition", [])).toBe(false)
      expect(evaluate(id, "email_out", "subject", outLevels)).toBe("3 stock level(s) are out of stock")
      expect(evaluate(id, "email_out", "text", outLevels)).toBe("ZERO at sloc_1: 0 available, EMPTY at sloc_1: 0 available, OVERSOLD at sloc_1: -2 available")
      expect(evaluate(id, "email_out", "to", outLevels)).toBe("purchasing@example.com")
      expect(evaluate(id, "email", "to", outLevels)).toBe("purchasing@example.com")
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
