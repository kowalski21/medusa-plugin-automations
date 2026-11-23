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
  it("treats a blank option value as no such option when asked, as in an export of mixed products", () => {
    const rows = [
      { handle: "shirt", title: "Shirt", sku: "S-1", size: "S", colour: "Red" }, { handle: "shirt", title: "Shirt", sku: "S-2", size: "M", colour: "Red" },
      { handle: "mug", title: "Mug", sku: "M-1", size: "", colour: "" },
      { handle: "cap", title: "Cap", sku: "C-1", size: "L", colour: "" },
    ]
    const mapping = { options: { Size: "size", Color: "colour" } }
    expect(normalizeProductRows(rows, "csv", mapping).issues[0]).toContain('Row 3: missing value for option "Size", "Color"')
    const skipped = normalizeProductRows(rows, "csv", { ...mapping, blank_option_values: "skip" })
    expect(skipped.issues).toEqual([])
    expect(skipped.rows.map(({ sku, options }) => [sku, options])).toEqual([
      ["S-1", { Size: "S", Color: "Red" }], ["S-2", { Size: "M", Color: "Red" }], ["M-1", { Default: "Default" }], ["C-1", { Size: "L" }],
    ])
  })
  it("still checks that the rows of one product agree when blanks are skipped", () => {
    const rows = [{ handle: "shirt", title: "Shirt", sku: "S-1", size: "S", colour: "Red" }, { handle: "shirt", title: "Shirt", sku: "S-2", size: "M", colour: "" }]
    expect(normalizeProductRows(rows, "csv", { options: { Size: "size", Color: "colour" }, blank_option_values: "skip" }).issues)
      .toEqual([expect.stringContaining("options differ from row 1")])
  })
  it("reads an ERP feed with nested paths", () => {
    const rows = [{ product: { handle: "mug", name: "Mug" }, code: "M-1" }]
    expect(normalizeProductRows(rows, "erp", { handle_field: "product.handle", title_field: "product.name", sku_field: "code" }).rows[0].sku).toBe("M-1")
  })
})

// Existing handles and SKUs come from the catalog; the query mock answers by entity.
const catalog = (existing: Record<string, unknown>[] = [], variants: Record<string, unknown>[] = [], found: string[] = []) => ({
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
    expect(plan.changes).toEqual([{ handle: "blue-shirt", title: "Blue shirt", variant_skus: ["S-1", "S-2"], action: "create", product_id: null }])
    expect(plan.write.create[0]).toMatchObject({
      handle: "blue-shirt", status: "draft", options: [{ title: "Size", values: ["S", "M"] }],
      variants: [{ sku: "S-1", options: { Size: "S" }, manage_inventory: true }, { sku: "S-2", options: { Size: "M" } }],
    })
  })
  it("links a shipping profile and sales channel when they exist, and rejects ones that do not", async () => {
    const ok = await planProductImport(snapshot(rows, { shipping_profile_id: "sp_1", sales_channel_id: "sc_1", status: "published" }), catalog([], [], ["sp_1", "sc_1"]))
    expect(ok.write.create[0]).toMatchObject({ shipping_profile_id: "sp_1", sales_channels: [{ id: "sc_1" }], status: "published" })
    const missing = await planProductImport(snapshot(rows, { shipping_profile_id: "sp_1", sales_channel_id: "sc_1" }), catalog())
    expect(missing.issues).toEqual(['Shipping profile "sp_1" was not found', 'Sales channel "sc_1" was not found'])
    expect(missing.write.create).toEqual([])
  })
  it("rejects or skips a product that already exists", async () => {
    const existing = catalog([{ handle: "blue-shirt" }])
    expect((await planProductImport(snapshot(rows), existing)).issues).toEqual(['Product "blue-shirt" already exists'])
    const skipped = await planProductImport(snapshot(rows, { if_exists: "skip" }), existing)
    expect(skipped.issues).toEqual([])
    expect(skipped.changes).toEqual([expect.objectContaining({ action: "unchanged", reason: "exists" })])
    expect(skipped.write.create).toEqual([])
  })
  it("rejects a SKU already used by another product", async () => {
    const plan = await planProductImport(snapshot(rows), catalog([], [{ sku: "S-2", product: { handle: "old-shirt" } }]))
    expect(plan.issues).toEqual(['SKU "S-2" is already used by a variant of product "old-shirt"'])
  })
})

// An existing "blue-shirt" with sizes S and M. S-1 has the title "S"; S-2 is titled "Medium".
const shirtProduct = { id: "prod_1", handle: "blue-shirt", title: "Blue shirt", description: "Old", options: [{ id: "opt_1", title: "Size", values: [{ value: "S" }, { value: "M" }, { value: "L" }] }] }
const shirtVariant = (id: string, sku: string, title: string, size: string, handle = "blue-shirt") =>
  ({ id, sku, title, product: { handle }, options: [{ value: size, option: { title: "Size" } }] })
const store = (variants = [shirtVariant("var_1", "S-1", "S", "S"), shirtVariant("var_2", "S-2", "Medium", "M")]) => catalog([shirtProduct], variants)
const update = (feedRows: ProductImportSnapshot["rows"]) => planProductImport(snapshot(feedRows, { if_exists: "update" }), store())

describe("planProductImport with if_exists update", () => {
  it("changes the title and description, renames variants and adds new ones, leaving the rest alone", async () => {
    const feedRows = feed([
      shirt("S-1", "S", { title: "Navy shirt", description: "New" }), shirt("S-2", "M", { title: "Navy shirt", description: "New" }),
      shirt("S-3", "L", { title: "Navy shirt", description: "New" }),
    ], { ...sizes, description_field: "description", variant_title_field: "vt" }).rows
    const plan = await update(feedRows)
    expect(plan.issues).toEqual([])
    expect(plan.write.create).toEqual([])
    expect(plan.write.update).toEqual([{ id: "prod_1", title: "Navy shirt", description: "New" }])
    expect(plan.write.create_variants).toEqual([expect.objectContaining({ product_id: "prod_1", sku: "S-3", options: { Size: "L" }, title: "L", manage_inventory: true })])
    expect(plan.write.update_variants).toEqual([{ id: "var_2", title: "M" }])
    expect(plan.changes).toEqual([expect.objectContaining({
      action: "update", product_id: "prod_1",
      fields: { title: { from: "Blue shirt", to: "Navy shirt" }, description: { from: "Old", to: "New" } },
      variants: [
        { sku: "S-1", action: "unchanged", previous_title: "S", title: "S" },
        { sku: "S-2", action: "update", previous_title: "Medium", title: "M" },
        { sku: "S-3", action: "create", previous_title: null, title: "L" },
      ],
    })])
  })
  it("renames a variant through a variant title column", async () => {
    const feedRows = feed([{ ...shirt("S-2", "M"), vt: "Medium" }, { ...shirt("S-1", "S"), vt: "Small" }], { ...sizes, variant_title_field: "vt" }).rows
    const plan = await update(feedRows)
    expect(plan.write.update_variants).toEqual([{ id: "var_1", title: "Small" }])
    expect(plan.write.update).toEqual([])
  })
  it("keeps the description when the feed has none, and reports unchanged when nothing differs", async () => {
    const plan = await update(feed([shirt("S-1", "S"), shirt("S-2", "M", { })], sizes).rows.map((row, index) => ({ ...row, variant_title: index ? "Medium" : "S" })))
    expect(plan.changes[0]).toMatchObject({ action: "unchanged" })
    expect(plan.changes[0]).not.toHaveProperty("fields")
    expect(plan.write).toEqual({ create: [], update: [], add_option_values: [], create_variants: [], update_variants: [] })
  })
  it("rejects option changes, mismatched option names and SKUs of other products", async () => {
    expect((await update(feed([shirt("S-1", "XL")], sizes).rows)).issues).toEqual(['SKU "S-1": option values of an existing variant cannot be changed'])
    expect((await update(feed([shirt("S-1", "S", { colour: "red" })], { options: { Color: "colour" } }).rows)).issues[0]).toContain("must match the product's (Size)")
    const other = catalog([shirtProduct], [shirtVariant("var_9", "S-9", "S", "S", "other-shirt")])
    expect((await planProductImport(snapshot(feed([shirt("S-9", "S")], sizes).rows, { if_exists: "update" }), other)).issues)
      .toEqual(['SKU "S-9" is already used by a variant of product "other-shirt"'])
  })
  it("adds the option values new variants need, for that product only", async () => {
    const plan = await update(feed([shirt("S-3", "XL"), shirt("S-5", "XXL")], sizes).rows)
    expect(plan.issues).toEqual([])
    expect(plan.write.add_option_values).toEqual([{ product_id: "prod_1", product_option_id: "opt_1", add: [{ value: "XL" }, { value: "XXL" }] }])
    expect(plan.write.create_variants.map(({ sku, options }) => [sku, options.Size])).toEqual([["S-3", "XL"], ["S-5", "XXL"]])
    expect(plan.changes[0]).toMatchObject({ new_option_values: { Size: ["XL", "XXL"] } })
  })
  it("adds nothing when the product already has the value", async () => {
    const plan = await update(feed([shirt("S-3", "L")], sizes).rows)
    expect(plan.write.add_option_values).toEqual([])
    expect(plan.changes[0]).not.toHaveProperty("new_option_values")
  })
  it("still creates the products that are new", async () => {
    const mixed = feed([shirt("S-1", "S"), { handle: "mug", title: "Mug", sku: "MUG-1", size: "" }], { ...sizes })
    expect(mixed.issues).toHaveLength(1)
    const plan = await update([...feed([shirt("S-1", "S", { title: "Navy shirt" })], sizes).rows, ...feed([{ handle: "mug", title: "Mug", sku: "MUG-1" }]).rows.map((row) => ({ ...row, options: { Size: "Default" } }))])
    expect(plan.write.create).toHaveLength(1)
    expect(plan.changes.map(({ handle, action }) => `${handle} ${action}`)).toEqual(["blue-shirt update", "mug create"])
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
