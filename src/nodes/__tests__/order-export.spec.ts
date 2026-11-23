import "../index"
import { readOrders } from "../../export/orders"
import { getNode } from "../registry"

// What Medusa returns once an order-level total is requested: the Shirt has a 4.00 discount and 10% tax on 36.00.
const order = (id: string, extra: Record<string, unknown> = {}) => ({
  id, display_id: 1, created_at: "2026-11-02T10:00:00.000Z", status: "pending", email: "a@example.com", currency_code: "usd",
  total: 48.4, tax_total: 3.9, discount_subtotal: 4, shipping_subtotal: 3, summary: { paid_total: 48.4, refunded_total: "5" },
  items: [
    { variant_sku: "S-1", title: "Shirt", quantity: 2, unit_price: 20, subtotal: 40, discount_subtotal: 4, tax_total: 3.6, total: 39.6 },
    { variant_sku: null, title: "Gift", quantity: 1, unit_price: "5.5", subtotal: "5.5", discount_subtotal: 0, tax_total: 0, total: "5.5" },
  ], ...extra,
})
const store = (orders: any[]) => {
  const calls: any[] = []
  const container = { resolve: () => ({ graph: async (args: any) => { calls.push(args); return { data: orders.slice(args.pagination.skip, args.pagination.skip + args.pagination.take) } } }) } as any
  return Object.assign(container, { calls })
}

describe("readOrders", () => {
  const options = { since: "", until: "", status: "", includeEmail: false, maxRows: 100 }
  it("writes one row per line item with line totals, and the order's amounts on its first row only", async () => {
    const container = store([order("o1"), order("o2", { items: [] })])
    const result = await readOrders(container, options) as any
    expect(result.orders).toBe(2)
    expect(result.columns).not.toContain("email")
    expect(result.rows).toHaveLength(3)
    expect(result.rows[0]).toEqual({
      order_id: "o1", display_id: 1, created_at: "2026-11-02T10:00:00.000Z", status: "pending", currency_code: "usd", sku: "S-1", item_title: "Shirt", quantity: 2, unit_price: 20,
      line_subtotal: 40, line_discount: 4, line_tax: 3.6, line_total: 39.6, order_shipping: 3, order_discount: 4, order_tax: 3.9, order_total: 48.4, order_paid: 48.4, order_refunded: 5,
    })
    expect(result.rows[1]).toMatchObject({ sku: "", unit_price: 5.5, line_subtotal: 5.5, line_total: 5.5, order_shipping: "", order_discount: "", order_tax: "", order_total: "", order_paid: "", order_refunded: "" })
    expect(result.rows[2]).toMatchObject({ order_id: "o2", sku: "", quantity: "", unit_price: "", line_total: "", order_total: 48.4 })
    // Adding up a column never counts an order twice, and the order total is the lines plus shipping.
    const sum = (column: string) => result.rows.slice(0, 2).reduce((total: number, row: any) => total + (Number(row[column]) || 0), 0)
    expect(sum("order_total")).toBe(48.4)
    expect(Math.round((sum("line_total") + 3 * 1.1) * 100) / 100).toBe(48.4)
    expect(container.calls[0].fields).toEqual(expect.arrayContaining(["total", "items.total", "items.discount_subtotal", "summary.paid_total", "summary.refunded_total"]))
    expect(container.calls[0].fields).not.toContain("email")
  })
  it("leaves paid and refunded blank when the order has no summary", async () => {
    const result = await readOrders(store([order("o1", { summary: undefined })]), options) as any
    expect(result.rows[0]).toMatchObject({ order_total: 48.4, order_paid: "", order_refunded: "" })
    expect(result.columns.slice(-2)).toEqual(["order_paid", "order_refunded"])
  })
  it("rounds every amount to the currency's decimals", async () => {
    const odd = (currency_code: string) => order("o1", { currency_code, total: 0.1 + 0.2, items: [{ variant_sku: "X", title: "X", quantity: 3, unit_price: 0.1, subtotal: 0.1 * 3, discount_subtotal: 0, tax_total: 0, total: 0.1 * 3 }] })
    const usd = ((await readOrders(store([odd("usd")]), options)) as any).rows[0]
    expect([usd.line_subtotal, usd.order_total]).toEqual([0.3, 0.3])
    expect(((await readOrders(store([odd("jpy")]), options)) as any).rows[0].line_subtotal).toBe(0)
  })
  it("adds the email column only when asked", async () => {
    const result = await readOrders(store([order("o1")]), { ...options, includeEmail: true }) as any
    expect(result.columns[4]).toBe("email")
    expect(result.rows[0].email).toBe("a@example.com")
  })
  it("filters by date range (start included, end not) and status, oldest first", async () => {
    const container = store([])
    await readOrders(container, { ...options, since: "2026-11-01T00:00:00.000Z", until: "2026-12-01T00:00:00.000Z", status: "completed" })
    expect(container.calls[0].filters).toEqual({ status: "completed", created_at: { $gte: "2026-11-01T00:00:00.000Z", $lt: "2026-12-01T00:00:00.000Z" } })
    expect(container.calls[0].pagination.order).toEqual({ created_at: "ASC", id: "ASC" })
  })
  it("reads every page and fails fast past the row limit", async () => {
    const many = Array.from({ length: 250 }, (_, i) => order(`o${i}`, { items: [] }))
    const container = store(many)
    expect(((await readOrders(container, { ...options, maxRows: 1000 })) as any).orders).toBe(250)
    expect(container.calls.map((c: any) => c.pagination.skip)).toEqual([0, 100, 200])
    expect(await readOrders(store(many), { ...options, maxRows: 10 })).toEqual({ tooMany: true })
  })
})

describe("order_export", () => {
  const run = (parameters: Record<string, unknown>, container: any, runAttachments?: any) =>
    getNode("order_export")!.execute({ parameters, input: null, container, trigger: { type: "manual", data: null }, automation: { id: "a", name: "A" }, runAttachments } as any) as Promise<any>
  const attachments = () => {
    const calls: [string, any][] = []
    return { calls, runAttachments: async (port: string, input: unknown) => {
      calls.push([port, input])
      return port === "format" ? [{ node_name: "F", output: { content: "x", mime_type: "text/csv", extension: "csv" } }] : [{ node_name: "D", output: { id: "f" } }]
    } }
  }
  it("exports through the shared formats and destinations", async () => {
    const { calls, runAttachments } = attachments()
    const result = await run({ since: "2026-11-01", filename: "orders" }, store([order("o1")]), runAttachments)
    expect(result.branch).toBe("exported")
    expect(result.output).toMatchObject({ filename: "orders.csv", orders: 1, rows: 2, bytes: 1 })
    expect(calls[0][1].columns).toEqual(expect.arrayContaining(["line_total", "order_total"]))
    expect(calls[1]).toEqual(["destinations", { filename: "orders.csv", content: "x", mime_type: "text/csv", rows: 2 }])
    expect((await run({}, store([]), runAttachments)).output.filename).toMatch(/^order-export-\d{4}-/)
  })
  it("rejects instead of truncating", async () => {
    const { calls, runAttachments } = attachments()
    const result = await run({ max_rows: 1 }, store([order("o1")]), runAttachments)
    expect(result.branch).toBe("rejected")
    expect(calls).toEqual([])
  })
  it("validates dates, status and limits", async () => {
    const { runAttachments } = attachments()
    await expect(run({ since: "yesterday" }, store([]), runAttachments)).rejects.toThrow("must be a date")
    await expect(run({ since: "2026-11-05", until: "2026-11-01" }, store([]), runAttachments)).rejects.toThrow("later than")
    await expect(run({ status: "shipped" }, store([]), runAttachments)).rejects.toThrow("status must be one of")
    await expect(run({ max_rows: 0 }, store([]), runAttachments)).rejects.toThrow("maximum rows")
    expect(getNode("order_export")!.check!({ since: "nope", max_rows: 0 } as any)).toHaveLength(2)
    expect(getNode("order_export")!.check!({ since: "={{ $trigger.data.since }}" } as any)).toEqual([])
  })
})
