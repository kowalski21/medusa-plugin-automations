import { summarizeNode, validateDataNode, renameFieldsNode, aggregateNode, filterNode, limitNode, sortNode, splitOutNode } from "../builtin/data"
import { evaluateExpression } from "../../expression"

const orders = [
  { id: "a", total: 50, customer: { email: "x@x.com" }, tags: ["new"] },
  { id: "b", total: 250, customer: { email: "y@y.com" }, tags: [] },
  { id: "c", total: 120, customer: { email: "x@x.com" }, tags: ["vip"] },
  { id: "d", total: null, customer: { email: "z@z.com" }, tags: [] },
]

// what the executor gives a node: `evaluate` with the node's own context plus extra variables
const evaluate = (expression: unknown, scope?: Record<string, unknown>) =>
  typeof expression === "string" && expression.startsWith("=") ? evaluateExpression(expression, { $json: null, ...scope } as any) : expression
const run = async (node: any, parameters: Record<string, unknown>, input: unknown = orders) =>
  node.execute({ parameters, input, evaluate, trigger: { type: "manual", data: {} }, automation: { id: "a", name: "A" }, container: {} as any })

describe("filter", () => {
  it("keeps the items a condition on $item is true for", async () => {
    const { output } = await run(filterNode, { condition: "={{ $item.total > 100 }}" })
    expect((output as any[]).map((o) => o.id)).toEqual(["b", "c"])
  })
  it("can keep the ones that do not match, and knows $index", async () => {
    expect(((await run(filterNode, { condition: "={{ $item.total > 100 }}", keep: "not_matching" })).output as any[]).map((o) => o.id)).toEqual(["a", "d"])
    expect(((await run(filterNode, { condition: "={{ $index < 2 }}" })).output as any[]).length).toBe(2)
  })
  it("takes the list from items when given, and explains when there is no list", async () => {
    expect(((await run(filterNode, { items: [1, 2, 3], condition: "={{ $item > 1 }}" }, "ignored")).output)).toEqual([2, 3])
    await expect(run(filterNode, { condition: "={{ true }}" }, { items: [] })).rejects.toThrow(/needs a list but got an object/)
  })
})

describe("sort", () => {
  it("sorts by a field, numbers by size, with missing values last in both directions", async () => {
    expect(((await run(sortNode, { by: "total" })).output as any[]).map((o) => o.id)).toEqual(["a", "c", "b", "d"])
    expect(((await run(sortNode, { by: "total", order: "desc" })).output as any[]).map((o) => o.id)).toEqual(["b", "c", "a", "d"])
  })
  it("sorts by a nested path or an expression, and by the items themselves", async () => {
    expect(((await run(sortNode, { by: "customer.email", order: "desc" })).output as any[]).map((o) => o.id)).toEqual(["d", "b", "a", "c"])
    expect(((await run(sortNode, { by: "={{ $item.tags.length }}" })).output as any[]).map((o) => o.id).slice(0, 2)).toEqual(["b", "d"])
    expect((await run(sortNode, {}, ["b", "a", "10", "9"])).output).toEqual(["9", "10", "a", "b"])
  })
  it("keeps equal items in their order", async () => {
    const out = (await run(sortNode, { by: "k" }, [{ k: 1, n: "first" }, { k: 1, n: "second" }, { k: 0, n: "zero" }])).output as any[]
    expect(out.map((o) => o.n)).toEqual(["zero", "first", "second"])
  })
})

describe("limit", () => {
  it("takes the first or last N, after skipping", async () => {
    expect((await run(limitNode, { count: 2 }, [1, 2, 3, 4, 5])).output).toEqual([1, 2])
    expect((await run(limitNode, { count: 2, skip: 1 }, [1, 2, 3, 4, 5])).output).toEqual([2, 3])
    expect((await run(limitNode, { count: 2, from: "end" }, [1, 2, 3, 4, 5])).output).toEqual([4, 5])
    expect((await run(limitNode, { count: 2, from: "end", skip: 1 }, [1, 2, 3, 4, 5])).output).toEqual([3, 4])
    expect((await run(limitNode, { count: 0, from: "end" }, [1, 2, 3])).output).toEqual([])
    expect((await run(limitNode, { count: 10 }, [1, 2])).output).toEqual([1, 2])
  })
  it("rejects a bad count", async () => {
    await expect(run(limitNode, { count: -1 }, [1])).rejects.toThrow(/whole numbers/)
    expect(limitNode.check!({ count: 1.5 } as any)).toHaveLength(1)
  })
})

describe("aggregate", () => {
  it("works out numbers and lists over the whole list", async () => {
    const { output } = await run(aggregateNode, {
      operations: [{ op: "count", as: "n" }, { op: "sum", field: "total" }, { op: "avg", field: "total", as: "mean" }, { op: "max", field: "total" }, { op: "list", field: "id", as: "ids" }, { op: "unique", field: "customer.email", as: "emails" }, { op: "first", field: "id", as: "first" }, { op: "last", field: "id", as: "last" }],
    })
    expect(output).toEqual({ n: 4, sum_total: 420, mean: 140, max_total: 250, ids: ["a", "b", "c", "d"], emails: ["x@x.com", "y@y.com", "z@z.com"], first: "a", last: "d" })
  })
  it("groups by a field", async () => {
    const { output } = await run(aggregateNode, { group_by: "customer.email", operations: [{ op: "count", as: "orders" }, { op: "sum", field: "total", as: "spent" }] })
    expect(output).toEqual([
      { key: "x@x.com", orders: 2, spent: 170 },
      { key: "y@y.com", orders: 1, spent: 250 },
      { key: "z@z.com", orders: 1, spent: 0 },
    ])
  })
  it("counts the items when no operation is given, ignores text that is not a number, and validates", async () => {
    expect((await run(aggregateNode, {})).output).toEqual({ count: 4 })
    expect((await run(aggregateNode, { operations: [{ op: "sum", field: "v" }] }, [{ v: "2" }, { v: "x" }, { v: 3 }])).output).toEqual({ sum_v: 5 })
    await expect(run(aggregateNode, { operations: [{ op: "median" }] })).rejects.toThrow(/unknown operation/)
    expect(aggregateNode.check!({ operations: [] } as any)).toHaveLength(1)
  })
})

describe("split out", () => {
  const order = { id: "o1", customer: { email: "x@x.com" }, items: [{ sku: "a" }, { sku: "b" }] }
  it("passes on the list inside the data, with fields of the parent copied onto each item", async () => {
    expect((await run(splitOutNode, { field: "items" }, order)).output).toEqual(order.items)
    expect((await run(splitOutNode, { field: "items", include: ["id", "customer.email"] }, order)).output).toEqual([
      { sku: "a", id: "o1", email: "x@x.com" },
      { sku: "b", id: "o1", email: "x@x.com" },
    ])
  })
  it("says when there is no list there", async () => {
    await expect(run(splitOutNode, { field: "nope" }, order)).rejects.toThrow(/"nope" is not a list/)
    await expect(run(splitOutNode, {}, order)).rejects.toThrow(/not a list/)
  })
})

describe("report and import nodes", () => {
  it("keeps currencies separate and uses named grouping columns", async () => {
    const operations = [{ op: "count" }, { op: "sum", field: "amount", as: "sales" }, { op: "avg", field: "amount" }]
    const items = [
      { shop: { id: 1 }, currency: "GHS", amount: "5" },
      { shop: { id: 1 }, currency: "USD", amount: 9 },
      { shop: { id: 1 }, currency: "GHS", amount: 3 },
    ]
    expect((await run(summarizeNode, { group_by: ["shop.id", "currency"], operations, items })).output).toEqual([
      { "shop.id": 1, currency: "GHS", count: 2, sales: 8, avg_amount: 4 },
      { "shop.id": 1, currency: "USD", count: 1, sales: 9, avg_amount: 9 },
    ])
    expect((await run(summarizeNode, { operations }, [])).output).toEqual([{ count: 0, sales: 0, avg_amount: null }])
    await expect(run(summarizeNode, { operations, group_by: ["sales"] })).rejects.toThrow(/output name/)
  })

  it("preserves valid values and reports every failed check with the source index", async () => {
    const rules = [
      { field: "qty", kind: "integer", min: 0, max: 10 },
      { field: "customer.email", kind: "email", required: false },
      { field: "paid", kind: "boolean" },
    ]
    const good = { qty: "0", paid: false }
    const bad = { qty: 11, customer: { email: "oops" } }
    expect(await run(validateDataNode, { rules }, [good, bad])).toMatchObject({
      branch: "invalid", output: { valid: [good], invalid: [{
        index: 1, item: bad, errors: ["qty: maximum 10", "customer.email: expected email", "paid: required"],
      }] },
    })
    expect((await run(validateDataNode, { rules }, [good])).branch).toBe("valid")
    await expect(run(validateDataNode, { rules: [] })).rejects.toThrow(/one rule/)
  })

  it("swaps fields simultaneously and refuses data loss", async () => {
    const mappings = [{ from: "a", to: "b" }, { from: "b", to: "a" }]
    const row = { a: 0, b: false, keep: "x" }
    expect((await run(renameFieldsNode, { mappings }, row)).output).toEqual({ a: false, b: 0, keep: "x" })
    expect((await run(renameFieldsNode, { mappings }, [{ a: 1 }, {}])).output).toEqual([{ b: 1 }, {}])
    await expect(run(renameFieldsNode, { mappings: mappings.slice(0, 1) }, [row])).rejects.toThrow(/already exists/)
    expect(row.a).toBe(0)
  })
})
