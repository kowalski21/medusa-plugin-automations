import "../index"
import { findCustomers, MAX_ORDERS_SCANNED, summarizeOrders } from "../../lookup/customers"
import { findOrders, shapeOrder } from "../../lookup/orders"
import { roundAmount, tidyOrder } from "../../lookup/common"
import { getNode } from "../registry"

const base = { trigger: { type: "manual", data: null }, automation: { id: "a", name: "A" }, input: null }
const rawOrder = (over: Record<string, unknown> = {}) => ({
  id: "o1", display_id: 7, status: "pending", currency_code: "usd", created_at: "2026-11-02T10:00:00.000Z", email: "a@example.com", customer_id: "cus_1",
  total: 48.4, tax_total: 3.9, discount_subtotal: 4, shipping_subtotal: 3, summary: { paid_total: 48.4, refunded_total: 0 },
  items: [
    { id: "i1", variant_id: "v1", product_id: "p1", variant_sku: "S-1", title: "Shirt", quantity: 2, unit_price: 20, subtotal: 40, discount_subtotal: 4, tax_total: 3.6, total: 39.6 },
    { id: "i2", variant_id: null, product_id: null, variant_sku: null, title: "Gift", quantity: "1", unit_price: "5.5", subtotal: 5.5, discount_subtotal: 0, tax_total: 0, total: 5.5 },
  ], ...over,
})
/** A Query that answers per entity, and keeps what it was asked. */
const store = (answers: Record<string, any[]>, count?: number) => {
  const calls: any[] = []
  const container = { resolve: () => ({ graph: async (args: any) => {
    calls.push(args)
    const all = answers[args.entity] ?? []
    return { data: all.slice(args.pagination.skip, args.pagination.skip + args.pagination.take), metadata: { count: count ?? all.length } }
  } }) } as any
  return Object.assign(container, { calls })
}

describe("money helpers", () => {
  it("rounds to the currency, and tidies an order of raw copies and float noise", () => {
    expect(roundAmount(0.1 * 3, "usd")).toBe(0.3)
    expect(roundAmount(1234.5, "jpy")).toBe(1235)
    expect(roundAmount(2.5, "zzz")).toBe(2.5)
    expect(tidyOrder({ id: "o", currency_code: "usd", total: 0.1 * 3, raw_total: { value: "0.3", precision: 20 }, summary: { paid_total: 20.000000001 },
      items: [{ quantity: 2.5, unit_price: 19.999999999, total: 1 / 3, raw_unit_price: { value: "20" } }], metadata: { total: 1 / 3 } }))
      .toEqual({ id: "o", currency_code: "usd", total: 0.3, summary: { paid_total: 20 }, items: [{ quantity: 2.5, unit_price: 20, total: 0.33 }], metadata: { total: 1 / 3 } })
  })
})

describe("amounts as Medusa returns them", () => {
  /** Like Medusa's BigNumber: a number inside, which JSON.stringify gets through toJSON. */
  class Amount { constructor(private numeric_: number) {} toJSON() { return this.numeric_ } }
  it("turns BigNumber amounts into numbers, rounded, and does not copy them as plain objects", () => {
    const tidy: any = tidyOrder({ currency_code: "usd", total: new Amount(48.4), items: [{ title: "S", quantity: new Amount(2), total: new Amount(39.6000000001), raw_total: { value: "1" } }], created_at: new Date("2026-01-01T00:00:00Z") })
    expect(tidy.total).toBe(48.4)
    expect(tidy.items[0]).toEqual({ title: "S", quantity: 2, total: 39.6 })
    expect(tidy.created_at).toEqual(new Date("2026-01-01T00:00:00Z"))
    expect(JSON.stringify(tidy)).not.toContain("numeric_")
  })
})

describe("findOrders", () => {
  it("names the fields, rounds amounts and keeps the order's own totals", () => {
    const shaped = shapeOrder(rawOrder())
    expect(shaped).toMatchObject({ id: "o1", display_id: 7, email: "a@example.com", customer_id: "cus_1", created_at: "2026-11-02T10:00:00.000Z" })
    expect(shaped.totals).toEqual({ shipping: 3, discount: 4, tax: 3.9, total: 48.4, paid: 48.4, refunded: 0 })
    expect(shaped.items[0]).toEqual({ id: "i1", variant_id: "v1", product_id: "p1", sku: "S-1", title: "Shirt", quantity: 2, unit_price: 20, subtotal: 40, discount: 4, tax: 3.6, total: 39.6 })
    expect(shaped.items[1]).toMatchObject({ sku: null, quantity: 1, unit_price: 5.5, total: 5.5 })
    expect(shapeOrder(rawOrder({ summary: undefined })).totals).toMatchObject({ paid: null, refunded: null })
  })
  it("filters, asks for the order-level total, and reports how many match in all", async () => {
    const container = store({ order: [rawOrder(), rawOrder({ id: "o2" })] }, 9)
    const result = await findOrders(container, { customer_email: "a@example.com", status: "pending", since: "2026-11-01T00:00:00.000Z", until: "2026-12-01T00:00:00.000Z", limit: 2 })
    expect(result.orders.map((order) => order.id)).toEqual(["o1", "o2"])
    expect(result.matching).toBe(9)
    expect(container.calls[0].filters).toEqual({ email: "a@example.com", status: "pending", created_at: { $gte: "2026-11-01T00:00:00.000Z", $lt: "2026-12-01T00:00:00.000Z" } })
    expect(container.calls[0].fields).toEqual(expect.arrayContaining(["total", "items.total", "summary.paid_total"]))
    expect(container.calls[0].pagination).toEqual({ take: 2, skip: 0, order: { created_at: "DESC", id: "DESC" } })
    const byNumber = store({ order: [] })
    await findOrders(byNumber, { display_id: 1042, order_id: "o9", customer_id: "cus_1", limit: 5 })
    expect(byNumber.calls[0].filters).toEqual({ id: "o9", display_id: 1042, customer_id: "cus_1" })
  })
})

describe("customers", () => {
  const customer = (id: string, over: Record<string, unknown> = {}) => ({ id, email: `${id}@example.com`, first_name: "Ada", last_name: null, phone: null, company_name: null, has_account: 1, created_at: "2026-10-01T00:00:00.000Z", groups: [{ id: "cg1", name: "VIP", extra: 1 }], ...over })

  it("adds up non-canceled orders per currency and never mixes currencies", async () => {
    const container = store({ order: [
      { id: "a", status: "completed", currency_code: "usd", created_at: "2026-02-01T00:00:00.000Z", total: 10.1 },
      { id: "b", status: "pending", currency_code: "usd", created_at: "2026-01-01T00:00:00.000Z", total: 20.2 },
      { id: "c", status: "canceled", currency_code: "usd", created_at: "2026-03-01T00:00:00.000Z", total: 999 },
      { id: "d", status: "completed", currency_code: "eur", created_at: "2026-04-01T00:00:00.000Z", total: 5 },
    ] })
    expect(await summarizeOrders(container, "cus_1")).toEqual({
      complete: true, orders: 3, first_order_at: "2026-01-01T00:00:00.000Z", last_order_at: "2026-04-01T00:00:00.000Z",
      by_currency: [{ currency_code: "usd", orders: 2, total_spent: 30.3 }, { currency_code: "eur", orders: 1, total_spent: 5 }],
    })
    expect(container.calls[0].filters).toEqual({ customer_id: "cus_1" })
  })
  it("says so, rather than giving a partial total, when there are too many orders", async () => {
    const many = Array.from({ length: MAX_ORDERS_SCANNED + 1 }, (_, i) => ({ id: `o${i}`, status: "completed", currency_code: "usd", created_at: "2026-01-01T00:00:00.000Z", total: 1 }))
    expect(await summarizeOrders(store({ order: many }), "cus_1")).toEqual({ complete: false, scanned: MAX_ORDERS_SCANNED })
  })
  it("finds customers with groups, and the order summary only when asked", async () => {
    const container = store({ customer: [customer("c1")], order: [] })
    const plain = await findCustomers(container, { email: "c1@example.com", limit: 5, includeOrders: false })
    expect(plain.customers[0]).toEqual({ id: "c1", email: "c1@example.com", first_name: "Ada", last_name: null, phone: null, company_name: null, has_account: true, created_at: "2026-10-01T00:00:00.000Z", groups: [{ id: "cg1", name: "VIP" }] })
    expect(container.calls.map((call) => call.entity)).toEqual(["customer"])
    const withOrders = await findCustomers(store({ customer: [customer("c1")], order: [] }), { limit: 5, includeOrders: true })
    expect(withOrders.customers[0]).toMatchObject({ order_summary: { complete: true, orders: 0, by_currency: [] } })
  })
})

describe("lookup nodes", () => {
  // The runner hands over the written expression of a deferred key, and `evaluate` gives its value (here: whatever `$json` holds).
  const run = (type: string, parameters: Record<string, unknown>, container: any, data: Record<string, unknown> = {}) =>
    getNode(type)!.execute({ parameters, container, ...base, evaluate: (value: unknown) => (typeof value === "string" && value.startsWith("=$json.") ? data[value.slice(7)] : value) } as any) as Promise<any>

  it("order_lookup follows found or not_found, with the first order as `order`", async () => {
    const found = await run("order_lookup", { customer_email: " A@Example.com ", status: "any" }, store({ order: [rawOrder()] }))
    expect(found.branch).toBe("found")
    expect(found.output).toMatchObject({ count: 1, matching: 1, order: { id: "o1" }, orders: [{ id: "o1" }] })
    const container = store({ order: [] })
    const none = await run("order_lookup", { display_id: "1042" }, container)
    expect(none).toMatchObject({ branch: "not_found", output: { count: 0, order: null, orders: [] } })
    expect(container.calls[0].filters).toEqual({ display_id: 1042 })
    expect((await run("order_lookup", { customer_email: "A@Example.com" }, container), container.calls[1].filters)).toEqual({ email: "a@example.com" })
  })
  it("fails, instead of returning other people's orders, when a key was set but is empty", async () => {
    const container = store({ order: [rawOrder()] })
    for (const parameters of [{ customer_email: "" }, { customer_email: "  " }, { order_id: null }, { display_id: {} }, { customer_id: [] }]) {
      await expect(run("order_lookup", parameters, container)).rejects.toThrow("is set but empty")
    }
    // An expression with no value is exactly what the runner would otherwise drop from the filter.
    await expect(run("order_lookup", { customer_email: "=$json.email" }, container, {})).rejects.toThrow("customer_email is set but empty")
    await expect(run("order_lookup", { customer_email: "=$json.email" }, container, { email: "" })).rejects.toThrow("is set but empty")
    await expect(run("customer_lookup", { email: "=$json.email" }, store({ customer: [] }), {})).rejects.toThrow("email is set but empty")
    await expect(run("customer_lookup", { email: "" }, store({ customer: [] }))).rejects.toThrow("email is set but empty")
    expect(container.calls).toEqual([])
    // A key that is not set is simply not a filter, and an expression with a value is one.
    expect((await run("order_lookup", {}, container)).output.count).toBe(1)
    expect((await run("order_lookup", { customer_email: "=$json.email" }, container, { email: "A@B.com" })).output.count).toBe(1)
    expect(container.calls.map((call: any) => call.filters)).toEqual([{}, { email: "a@b.com" }])
    expect(getNode("order_lookup")!.deferred).toEqual(["order_id", "display_id", "customer_email", "customer_id"])
    expect(getNode("customer_lookup")!.deferred).toEqual(["customer_id", "email"])
  })
  it("validates its settings", async () => {
    const container = store({})
    await expect(run("order_lookup", { display_id: "abc" }, container)).rejects.toThrow("whole number")
    await expect(run("order_lookup", { status: "lost" }, container)).rejects.toThrow("status must be one of")
    await expect(run("order_lookup", { limit: 101 }, container)).rejects.toThrow("limit must be")
    await expect(run("order_lookup", { since: "2026-11-05", until: "2026-11-01" }, container)).rejects.toThrow("later than")
    await expect(run("order_lookup", { since: "yesterday" }, container)).rejects.toThrow("must be a date")
    await expect(run("customer_lookup", { include_order_summary: true, limit: 51 }, container)).rejects.toThrow("from 1 to 50")
    expect(container.calls).toEqual([])
    expect(getNode("order_lookup")!.check!({ status: "lost", limit: 0, since: "x" })).toHaveLength(3)
    expect(getNode("order_lookup")!.check!({ since: "={{ $json.s }}", status: "=x" })).toEqual([])
    expect(getNode("customer_lookup")!.check!({ include_order_summary: true, limit: 60 })).toHaveLength(1)
  })
  it("customer_lookup gives the customer, groups and order summary", async () => {
    const container = store({ customer: [{ id: "c1", email: "c1@example.com", has_account: true, groups: [] }], order: [{ id: "a", status: "completed", currency_code: "usd", created_at: "2026-02-01T00:00:00.000Z", total: 10 }] })
    const result = await run("customer_lookup", { email: "C1@example.com", include_order_summary: true }, container)
    expect(result.branch).toBe("found")
    expect(result.output.customer).toMatchObject({ id: "c1", order_summary: { orders: 1, by_currency: [{ currency_code: "usd", total_spent: 10 }] } })
    expect(container.calls[0].filters).toEqual({ email: "c1@example.com" })
    expect((await run("customer_lookup", {}, store({ customer: [] }))).branch).toBe("not_found")
  })
})
