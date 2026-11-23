import "../index"
import { getNode } from "../registry"

const batch = (rows: [string, string, number][]) => ({
  rows: rows.map(([sku, location_id, stocked_quantity]) => ({ sku, location_id, stocked_quantity })),
  row_numbers: rows.map((_, index) => index + 2),
})

// One inventory item per SKU, with the given current levels at location "loc".
const containerWith = (current: Record<string, number>) => ({
  resolve: () => ({
    listInventoryItems: async () => Object.keys(current).map((sku) => ({ id: `item_${sku}`, sku })),
    listInventoryLevels: async () => Object.entries(current).map(([sku, stocked_quantity]) => (
      { inventory_item_id: `item_${sku}`, location_id: "loc", stocked_quantity }
    )),
  }),
}) as any

const run = async (type: string, parameters: Record<string, unknown>, input: unknown, container: any = {}) =>
  getNode(type)!.execute({
    parameters, input, container,
    trigger: { type: "manual", data: null }, automation: { id: "a", name: "A" },
  } as any) as Promise<{ output: { issues: string[] }; branch: string }>

describe("inventory_row_count", () => {
  it("rejects an empty feed by default", async () => {
    const result = await run("inventory_row_count", {}, batch([]))
    expect(result.branch).toBe("rejected")
    expect(result.output.issues[0]).toContain("fewer than the minimum 1")
  })
  it("enforces a minimum and a maximum", async () => {
    const rows = batch([["A", "loc", 1], ["B", "loc", 1], ["C", "loc", 1]])
    expect((await run("inventory_row_count", { minimum: 4 }, rows)).branch).toBe("rejected")
    expect((await run("inventory_row_count", { maximum: 2 }, rows)).output.issues[0]).toContain("more than the maximum 2")
    expect((await run("inventory_row_count", { minimum: 3, maximum: 3 }, rows)).branch).toBe("passed")
  })
  it("rejects inconsistent settings and a non-batch input", async () => {
    await expect(run("inventory_row_count", { minimum: 5, maximum: 2 }, batch([]))).rejects.toThrow("cannot be below")
    await expect(run("inventory_row_count", {}, { rows: [] })).rejects.toThrow("mapped stock batch")
  })
})

describe("inventory_delta_limit", () => {
  const current = containerWith({ A: 100, B: 100, ZERO: 0 })
  it("reports rows that move stock past the percentage, with the row number", async () => {
    const result = await run("inventory_delta_limit", { max_change_percent: 50 },
      batch([["A", "loc", 140], ["B", "loc", 10]]), current)
    expect(result.branch).toBe("rejected")
    expect(result.output.issues).toEqual([expect.stringContaining('Row 3 (SKU "B"): 100 to 10 changes stock by 90%')])
  })
  it("passes at exactly the limit and for small absolute changes", async () => {
    expect((await run("inventory_delta_limit", { max_change_percent: 50 }, batch([["A", "loc", 150]]), current)).branch).toBe("passed")
    expect((await run("inventory_delta_limit", { max_change_percent: 1, ignore_change_up_to: 5 }, batch([["A", "loc", 105]]), current)).branch).toBe("passed")
  })
  it("skips levels at zero, unknown SKUs and missing levels", async () => {
    const result = await run("inventory_delta_limit", { max_change_percent: 1 },
      batch([["ZERO", "loc", 500], ["NEW", "loc", 500], ["A", "other", 500]]), current)
    expect(result.branch).toBe("passed")
  })
  it("rejects an invalid limit", async () => {
    await expect(run("inventory_delta_limit", { max_change_percent: -1 }, batch([]), current)).rejects.toThrow("non-negative percentage")
    await expect(run("inventory_delta_limit", {}, batch([]), current)).rejects.toThrow("non-negative percentage")
  })
})
