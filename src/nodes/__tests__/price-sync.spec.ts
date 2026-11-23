import "../index"
import { getNode } from "../registry"
import { findPriceList, planPriceSync, priceKey } from "../../price-sync/plan"
import { normalizePriceRows } from "../builtin/price-sync"

const row = (sku: string, currency_code: string, amount: number, min_quantity: number | null = null, max_quantity: number | null = null) =>
  ({ sku, currency_code, amount, min_quantity, max_quantity })
const batch = (rows: ReturnType<typeof row>[], price_list_id = "plist_1") =>
  ({ rows, row_numbers: rows.map((_, index) => index + 1), context: { price_list_id } })

// One variant per SKU with a base price in USD. List prices live in the Pricing Module, not on the variant.
const baseVariants = () => [
  { id: "var_A", sku: "A", price_set: { id: "ps_A", prices: [
    { id: "price_A_base", amount: 90, currency_code: "usd", min_quantity: null, max_quantity: null, price_list_id: null, rules_count: 0 },
  ] } },
  { id: "var_B", sku: "B", price_set: { id: "ps_B", prices: [
    { id: "price_B_base", amount: 50, currency_code: "usd", min_quantity: null, max_quantity: null, price_list_id: null, rules_count: 0 },
  ] } },
]
const listPrice = (id: string, price_set_id: string, amount: number, extra: Record<string, unknown> = {}) =>
  ({ id, price_set_id, amount, currency_code: "usd", min_quantity: null, max_quantity: null, price_list_id: "plist_1", rules_count: 0, ...extra })
const defaultListPrices = () => [listPrice("price_A_list", "ps_A", 100)]

const containerWith = (listPrices = defaultListPrices(), lists: { id: string; title?: string }[] = [{ id: "plist_1", title: "Spring" }], currencies = ["usd", "eur"]) => ({
  resolve: (key: string) => key === "currency"
    ? { listCurrencies: async () => currencies.map((code) => ({ code })) }
    : key === "pricing"
      ? { listPrices: async (filter: any) => listPrices.filter((price) => filter.price_list_id.includes(price.price_list_id) && filter.price_set_id.includes(price.price_set_id)) }
      : { graph: async ({ entity, filters }: any) => ({
        data: entity === "price_list"
          ? lists.filter((list) => (!filters?.id || list.id === filters.id) && (!filters?.title || list.title === filters.title))
          : baseVariants(),
      }) },
}) as any

const run = async (type: string, parameters: Record<string, unknown>, input: unknown, container: any = {}) =>
  getNode(type)!.execute({ parameters, input, container, trigger: { type: "manual", data: null }, automation: { id: "a", name: "A" } } as any) as Promise<{ output: any; branch: string }>

describe("price mapping", () => {
  const csv = (rows: Record<string, string>[], mapping = {}) => normalizePriceRows(rows, "csv", { currency_code: "USD", ...mapping })
  it("reads major-unit amounts and lowercases the currency", () => {
    const result = csv([{ sku: "A", amount: "19.99" }])
    expect(result.issues).toEqual([])
    expect(result.rows).toEqual([row("A", "usd", 19.99)])
  })
  it("converts minor units using the currency's decimals", () => {
    expect(csv([{ sku: "A", amount: "1999" }], { amount_unit: "minor" }).rows[0].amount).toBe(19.99)
    expect(normalizePriceRows([{ sku: "A", amount: "500" }], "csv", { currency_code: "jpy", amount_unit: "minor" }).rows[0].amount).toBe(500)
  })
  it("rejects too many decimals, minor-unit fractions and bad amounts, with row numbers", () => {
    const { issues } = csv([{ sku: "A", amount: "19.999" }, { sku: "B", amount: "-1" }, { sku: "C", amount: "x" }])
    expect(issues).toHaveLength(3)
    expect(issues[0]).toContain("Row 1: amount must be a non-negative number with at most 2 decimal place(s) for USD")
    expect(csv([{ sku: "A", amount: "19.5" }], { amount_unit: "minor" }).issues[0]).toContain("whole number of minor units")
  })
  it("reads currency from the feed, with an optional map, and rejects unknown codes", () => {
    const rows = [{ sku: "A", amount: "5", currency: "EUR" }, { sku: "B", amount: "5", currency: "dollars" }]
    expect(normalizePriceRows(rows, "csv", {}).issues).toEqual([expect.stringContaining('Row 2: currency "dollars"')])
    expect(normalizePriceRows([rows[1]], "csv", { currencies: { dollars: "usd" } }).rows[0].currency_code).toBe("usd")
    expect(normalizePriceRows([rows[1]], "csv", { currencies: { other: "usd" } }).issues[0]).toContain("Row 1")
  })
  it("handles quantity tiers and rejects duplicates and inverted ranges", () => {
    const tiers = [{ sku: "A", amount: "9", min: "1", max: "9" }, { sku: "A", amount: "8", min: "10", max: "" }]
    const result = csv(tiers, { min_quantity_field: "min", max_quantity_field: "max" })
    expect(result.rows.map(({ min_quantity, max_quantity }) => [min_quantity, max_quantity])).toEqual([[1, 9], [10, null]])
    expect(csv([tiers[0], tiers[0]], { min_quantity_field: "min", max_quantity_field: "max" }).issues[0]).toContain("duplicate price")
    expect(csv([{ sku: "A", amount: "9", min: "5", max: "2" }], { min_quantity_field: "min", max_quantity_field: "max" }).issues[0]).toContain("minimum not above the maximum")
  })
})

describe("price_delta_limit", () => {
  const delta = (parameters: Record<string, unknown>, rows: ReturnType<typeof row>[], container = containerWith()) =>
    run("price_delta_limit", parameters, batch(rows), container)
  it("compares with the list price, then the base price", async () => {
    const result = await delta({ max_change_percent: 20 }, [row("A", "usd", 150), row("B", "usd", 100)])
    expect(result.branch).toBe("rejected")
    expect(result.output.issues).toEqual([
      expect.stringContaining('Row 1 (SKU "A", USD): 100 to 150 changes the price by 50%, over the 20% limit (against the price list price)'),
      expect.stringContaining('Row 2 (SKU "B", USD): 50 to 100 changes the price by 100%, over the 20% limit (against the base price)'),
    ])
  })
  it("passes within the limit, within the tolerance, and for prices with nothing to compare", async () => {
    expect((await delta({ max_change_percent: 20 }, [row("A", "usd", 110)])).branch).toBe("passed")
    expect((await delta({ max_change_percent: 1, ignore_change_up_to: 5 }, [row("A", "usd", 104)])).branch).toBe("passed")
    expect((await delta({ max_change_percent: 1 }, [row("A", "eur", 999), row("NEW", "usd", 999)])).branch).toBe("passed")
  })
  it("needs a price list from Price Sync and a valid limit", async () => {
    await expect(run("price_delta_limit", { max_change_percent: 10 }, { rows: [], row_numbers: [] }, containerWith())).rejects.toThrow("attached to Price Sync")
    await expect(delta({ max_change_percent: -1 }, [])).rejects.toThrow("non-negative")
  })
})

describe("price_bounds", () => {
  it("flags rows below the floor or above the ceiling", async () => {
    const result = await run("price_bounds", { minimum: 1, maximum: 100 }, batch([row("A", "usd", 0), row("B", "usd", 50), row("C", "usd", 1000)]))
    expect(result.output.issues).toEqual([
      expect.stringContaining("Row 1"), expect.stringContaining("Row 3"),
    ])
    expect(result.output.issues[0]).toContain("below the minimum 1")
    expect(result.output.issues[1]).toContain("above the maximum 100")
  })
  it("needs a bound, and a consistent pair", async () => {
    await expect(run("price_bounds", {}, batch([]))).rejects.toThrow("set a minimum")
    await expect(run("price_bounds", { minimum: 5, maximum: 1 }, batch([]))).rejects.toThrow("cannot be below")
  })
})

describe("planPriceSync with a list named by title", () => {
  const spring = { title: "Spring", description: "Created by Price Sync", status: "draft" as const }
  const byTitle = (title: string, rows: ReturnType<typeof row>[]) => ({ price_list_id: null, price_list: { ...spring, title }, rows })
  it("uses the single existing list with that title", async () => {
    const plan = await planPriceSync(byTitle("Spring", [row("A", "usd", 110)]), containerWith())
    expect(plan.issues).toEqual([])
    expect(plan.write).toMatchObject({ id: "plist_1", create_list: null })
    expect(plan.changes[0]).toMatchObject({ action: "update", previous_amount: 100 })
  })
  it("creates the list with all of its prices when there is none", async () => {
    const plan = await planPriceSync(byTitle("Summer", [row("A", "usd", 110), row("B", "usd", 60)]), containerWith())
    expect(plan.issues).toEqual([])
    expect(plan.changes.map(({ action }) => action)).toEqual(["create", "create"])
    expect(plan.write.id).toBeNull()
    expect(plan.write.create).toEqual([])
    expect(plan.write.create_list).toMatchObject({ title: "Summer", description: "Created by Price Sync", status: "draft" })
    expect(plan.write.create_list!.prices).toEqual([
      expect.objectContaining({ variant_id: "var_A", currency_code: "usd", amount: 110 }),
      expect.objectContaining({ variant_id: "var_B", amount: 60 }),
    ])
  })
  it("rejects a title shared by several lists", async () => {
    const lists = [{ id: "plist_1", title: "Spring" }, { id: "plist_2", title: "Spring" }]
    expect((await planPriceSync(byTitle("Spring", [row("A", "usd", 1)]), containerWith(undefined, lists))).issues)
      .toEqual(['2 price lists are titled "Spring". Use the price list ID instead'])
  })
  it("still validates the rows of a list that does not exist yet", async () => {
    const plan = await planPriceSync(byTitle("Summer", [row("ZZ", "usd", 1)]), containerWith())
    expect(plan.issues).toEqual(['SKU "ZZ": variant not found'])
    expect(plan.write.create_list).toBeNull()
  })
  it("resolves a list for the validators and the root", async () => {
    expect(await findPriceList({ price_list_id: "plist_1" }, containerWith())).toEqual({ id: "plist_1", issues: [] })
    expect(await findPriceList(byTitle("Summer", []), containerWith())).toEqual({ id: null, issues: [] })
    expect((await findPriceList({ price_list_id: null }, containerWith())).issues).toEqual(["Set a price list ID or a price list title"])
  })
})

describe("price_delta_limit for a list that does not exist yet", () => {
  it("compares with base prices only", async () => {
    const result = await run("price_delta_limit", { max_change_percent: 20 }, { ...batch([row("A", "usd", 150)]), context: { price_list_id: null } }, containerWith())
    expect(result.output.issues).toEqual([expect.stringContaining("90 to 150 changes the price by 66.7%, over the 20% limit (against the base price)")])
  })
})

describe("price_sync parameters", () => {
  const check = getNode("price_sync")!.check!
  it("needs exactly one of an ID and a title", () => {
    expect(check({} as any)).toEqual([expect.stringContaining("set a price list ID or a price list title")])
    expect(check({ price_list_id: "a", price_list_title: "b" } as any)).toEqual([expect.stringContaining("not both")])
    expect(check({ price_list_title: "b" } as any)).toEqual([])
    expect(check({ price_list_id: "a" } as any)).toEqual([])
  })
})

describe("planPriceSync", () => {
  it("creates, updates and leaves unchanged prices, with the percent change", async () => {
    const plan = await planPriceSync({ price_list_id: "plist_1", rows: [row("A", "usd", 110), row("B", "usd", 60)] }, containerWith())
    expect(plan.issues).toEqual([])
    expect(plan.changes).toEqual([
      expect.objectContaining({ sku: "A", action: "update", previous_amount: 100, change_percent: 10, price_id: "price_A_list" }),
      expect.objectContaining({ sku: "B", action: "create", previous_amount: null, change_percent: null, price_id: null }),
    ])
    expect(plan.write.update).toEqual([expect.objectContaining({ id: "price_A_list", variant_id: "var_A", amount: 110 })])
    expect(plan.write.create).toEqual([expect.objectContaining({ variant_id: "var_B", currency_code: "usd", amount: 60 })])
    const same = await planPriceSync({ price_list_id: "plist_1", rows: [row("A", "usd", 100)] }, containerWith())
    expect(same.changes[0].action).toBe("unchanged")
    expect(same.write.update).toEqual([])
  })
  it("reports a missing list, unknown SKU and currency, and ambiguous list prices", async () => {
    expect((await planPriceSync({ price_list_id: "nope", rows: [row("A", "usd", 1)] }, containerWith(undefined, []))).issues[0]).toContain('Price list "nope" was not found')
    const issues = (await planPriceSync({ price_list_id: "plist_1", rows: [row("ZZ", "usd", 1), row("A", "xxx", 1)] }, containerWith())).issues
    expect(issues).toEqual(expect.arrayContaining(['Unknown currency "xxx"', 'SKU "ZZ": variant not found']))
    const twice = [...defaultListPrices(), listPrice("dup", "ps_A", 1)]
    expect((await planPriceSync({ price_list_id: "plist_1", rows: [row("A", "usd", 5)] }, containerWith(twice))).issues[0]).toContain("2 prices for USD")
  })
  it("ignores list prices that have price rules and keys tiers separately", async () => {
    const ruled = [...defaultListPrices(), listPrice("ruled", "ps_A", 7, { rules_count: 1 })]
    expect((await planPriceSync({ price_list_id: "plist_1", rows: [row("A", "usd", 120)] }, containerWith(ruled))).changes[0].price_id).toBe("price_A_list")
    const tiered = await planPriceSync({ price_list_id: "plist_1", rows: [row("A", "usd", 80, 10, null)] }, containerWith())
    expect(tiered.changes[0].action).toBe("create")
    expect(priceKey(row("A", "usd", 1, 10))).not.toBe(priceKey(row("A", "usd", 1)))
  })
})

describe("planPriceSync for base prices", () => {
  const base = (rows: ReturnType<typeof row>[]) => ({ price_list_id: null, target: "base" as const, rows })
  it("updates and adds base prices, sending every base price of the set so none is deleted", async () => {
    const plan = await planPriceSync(base([row("A", "usd", 95), row("A", "eur", 80), row("B", "usd", 50)]), containerWith())
    expect(plan.issues).toEqual([])
    expect(plan.changes.map((c) => [c.sku, c.currency_code, c.action, c.previous_amount])).toEqual([
      ["A", "usd", "update", 90], ["A", "eur", "create", null], ["B", "usd", "unchanged", 50],
    ])
    // The list's own price (100) is ignored: only the base price is compared.
    expect(plan.write).toMatchObject({ id: null, create_list: null, create: [], update: [] })
    expect(plan.write.base_price_sets).toEqual([{ id: "ps_A", prices: [
      { id: "price_A_base", amount: 95, currency_code: "usd", min_quantity: null, max_quantity: null },
      { amount: 80, currency_code: "eur", min_quantity: null, max_quantity: null },
    ] }])
  })
  it("writes nothing when every price is unchanged", async () => {
    const plan = await planPriceSync(base([row("A", "usd", 90)]), containerWith())
    expect(plan.write.base_price_sets).toEqual([])
  })
  it("does not need a price list and does not look one up", async () => {
    expect(await findPriceList(base([]), {} as any)).toEqual({ id: null, issues: [] })
  })
})

describe("price_sync parameters for base prices", () => {
  const check = getNode("price_sync")!.check!
  it("takes no price list", () => {
    expect(check({ price_target: "base_prices" } as any)).toEqual([])
    expect(check({ price_target: "base_prices", price_list_id: "p" } as any)).toEqual(["parameters: base prices take no price list"])
    expect(check({} as any)).toEqual(["parameters: set a price list ID or a price list title"])
  })
})
