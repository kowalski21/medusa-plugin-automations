import "../index"
import { getNode } from "../registry"
import { planProductImport, type ProductImportSnapshot } from "../../product-import/plan"
import { normalizeProductRows } from "../builtin/product-import"

const feed = (rows: Record<string, string>[], mapping = {}) => normalizeProductRows(rows, "csv", mapping)
const shirt = (sku: string, size: string, extra: Record<string, string> = {}) => ({ handle: "blue-shirt", title: "Blue shirt", sku, size, ...extra })
const sizes = { options: { Size: "size" } }

describe("product mapping", () => {
  it("makes one row per variant, with option values and a derived variant title", () => {
    const { rows, row_numbers, issues } = feed([shirt("S-1", "S"), shirt("S-2", "M")], sizes)
    expect(issues).toEqual([])
    expect(row_numbers).toEqual([1, 2])
    expect(rows[1]).toEqual({ handle: "blue-shirt", title: "Blue shirt", description: null, sku: "S-2", variant_title: "M", options: { Size: "M" } })
  })
  it("gives a product without options a Default option and the SKU as its title", () => {
    expect(feed([{ handle: "mug", title: "Mug", sku: "MUG-1" }]).rows[0]).toMatchObject({ variant_title: "MUG-1", options: { Default: "Default" } })
  })
  it("reports row-level problems with row numbers", () => {
    const { issues } = feed([
      { handle: "Bad Handle", title: "T", sku: "A" }, { handle: "ok", title: "", sku: "B" }, { handle: "ok", title: "T", sku: "" },
      shirt("S-1", ""), shirt("S-9", "L"), shirt("S-9", "XL"),
    ], sizes)
    expect(issues).toEqual([
      expect.stringContaining("Row 1: handle must be lowercase"),
      "Row 2: missing title",
      "Row 3: missing SKU",
      'Row 4: missing value for option "Size"',
      expect.stringContaining('Row 6: duplicate SKU "S-9" (also row 5)'),
    ])
  })
  it("checks that the rows of one product agree", () => {
    const { issues } = feed([shirt("S-1", "S"), shirt("S-2", "S"), shirt("S-3", "M", { title: "Green shirt" })], sizes)
    expect(issues).toEqual(expect.arrayContaining([
      expect.stringContaining('Row 2 (SKU "S-2"): same option values as row 1'),
      expect.stringContaining('Row 3 (SKU "S-3"): title differs from row 1'),
    ]))
  })
  it("reads an ERP feed with nested paths", () => {
    const rows = [{ product: { handle: "mug", name: "Mug" }, code: "M-1" }]
    expect(normalizeProductRows(rows, "erp", { handle_field: "product.handle", title_field: "product.name", sku_field: "code" }).rows[0].sku).toBe("M-1")
  })
})

// Existing handles and SKUs come from the catalog; the query mock answers by entity.
const catalog = (existing: { handle: string }[] = [], variants: { sku: string; product?: { handle: string } }[] = [], found: string[] = []) => ({
  resolve: () => ({
    graph: async ({ entity, filters }: any) => ({
      data: entity === "product" ? existing : entity === "product_variant" ? variants
        : found.includes(filters.id) ? [{ id: filters.id }] : [],
    }),
  }),
}) as any
const snapshot = (rows: ProductImportSnapshot["rows"], extra: Partial<ProductImportSnapshot> = {}): ProductImportSnapshot =>
  ({ rows, status: "draft", if_exists: "reject", shipping_profile_id: null, sales_channel_id: null, ...extra })
const rows = feed([shirt("S-1", "S"), shirt("S-2", "M")], sizes).rows

describe("planProductImport", () => {
  it("builds a draft product with its options and variants", async () => {
    const plan = await planProductImport(snapshot(rows), catalog())
    expect(plan.issues).toEqual([])
    expect(plan.changes).toEqual([{ handle: "blue-shirt", title: "Blue shirt", variant_skus: ["S-1", "S-2"], action: "create" }])
    expect(plan.write.products[0]).toMatchObject({
      handle: "blue-shirt", status: "draft", options: [{ title: "Size", values: ["S", "M"] }],
      variants: [{ sku: "S-1", options: { Size: "S" }, manage_inventory: true }, { sku: "S-2", options: { Size: "M" } }],
    })
  })
  it("links a shipping profile and sales channel when they exist, and rejects ones that do not", async () => {
    const ok = await planProductImport(snapshot(rows, { shipping_profile_id: "sp_1", sales_channel_id: "sc_1", status: "published" }), catalog([], [], ["sp_1", "sc_1"]))
    expect(ok.write.products[0]).toMatchObject({ shipping_profile_id: "sp_1", sales_channels: [{ id: "sc_1" }], status: "published" })
    const missing = await planProductImport(snapshot(rows, { shipping_profile_id: "sp_1", sales_channel_id: "sc_1" }), catalog())
    expect(missing.issues).toEqual(['Shipping profile "sp_1" was not found', 'Sales channel "sc_1" was not found'])
    expect(missing.write.products).toEqual([])
  })
  it("rejects or skips a product that already exists", async () => {
    const existing = catalog([{ handle: "blue-shirt" }])
    expect((await planProductImport(snapshot(rows), existing)).issues).toEqual(['Product "blue-shirt" already exists'])
    const skipped = await planProductImport(snapshot(rows, { if_exists: "skip" }), existing)
    expect(skipped.issues).toEqual([])
    expect(skipped.changes).toEqual([expect.objectContaining({ action: "unchanged", reason: "exists" })])
    expect(skipped.write.products).toEqual([])
  })
  it("rejects a SKU already used by another product", async () => {
    const plan = await planProductImport(snapshot(rows), catalog([], [{ sku: "S-2", product: { handle: "old-shirt" } }]))
    expect(plan.issues).toEqual(['SKU "S-2" is already used by a variant of product "old-shirt"'])
  })
})

describe("product_sku_pattern", () => {
  const run = (parameters: Record<string, unknown>) => getNode("product_sku_pattern")!.execute({
    parameters, input: { rows, row_numbers: [1, 2] }, container: {}, trigger: { type: "manual", data: null }, automation: { id: "a", name: "A" },
  } as any) as any
  it("matches the whole SKU", async () => {
    expect((await run({ pattern: "S-\\d" })).branch).toBe("passed")
    expect((await run({ pattern: "S-1" })).output.issues).toEqual(['Row 2: SKU "S-2" does not match S-1'])
  })
  it("validates the pattern", async () => {
    expect(getNode("product_sku_pattern")!.check!({ pattern: "(" } as any)).toEqual([expect.stringContaining("not a valid")])
    await expect(Promise.resolve().then(() => run({ pattern: "(" }))).rejects.toThrow("not a valid regular expression")
  })
})
