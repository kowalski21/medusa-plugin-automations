import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import type { BatchPriceListPricesWorkflowDTO } from "@medusajs/framework/types"

/** An amount is in the currency's major unit, such as 19.99 for USD. */
export type PriceRow = {
  sku: string
  currency_code: string
  amount: number
  min_quantity: number | null
  max_quantity: number | null
}

/** A price list found or created by title. */
export type NewPriceList = { title: string; description: string; status: "draft" | "active" }

/**
 * `price_list_id` names an existing list. Without it, `price_list` names a list by title: the single list
 * with that title is used, and if there is none it is created with the prices. The key is left out when an
 * ID is used, so the snapshot (and the replay fingerprint) of an ID import does not change.
 */
export type PriceSyncSnapshot = {
  price_list_id: string | null
  price_list?: NewPriceList
  /** `base` writes the variants' own prices instead of a list's. Left out for lists, so list snapshots do not change. */
  target?: "base"
  rows: PriceRow[]
}

export type PriceChange = PriceRow & {
  variant_id: string
  price_id: string | null
  previous_amount: number | null
  change_percent: number | null
  action: "create" | "update" | "unchanged"
}

export type PriceSyncWrite = {
  /** The list to write into, or null when `create_list` makes it. */
  id: string | null
  /** A new list with all of its prices, for the first apply of a list named by title. */
  create_list: (NewPriceList & { prices: BatchPriceListPricesWorkflowDTO["create"] }) | null
  create: BatchPriceListPricesWorkflowDTO["create"]
  update: BatchPriceListPricesWorkflowDTO["update"]
  delete: string[]
  /**
   * Base prices, per price set. Updating a price set deletes the base prices missing from its list, so each
   * entry holds every base price the set has (with its ID) plus the new ones.
   */
  base_price_sets: { id: string; prices: { id?: string; amount: number; currency_code: string; min_quantity: number | null; max_quantity: number | null }[] }[]
}

export type PriceSyncPlan = {
  changes: PriceChange[]
  issues: string[]
  write: PriceSyncWrite
}

type ExistingPrice = {
  id: string
  amount: number
  currency_code: string
  min_quantity: number | null
  max_quantity: number | null
  price_list_id: string | null
  rules_count: number
}

type VariantPrices = { variant_ids: string[]; price_set_id: string | null; prices: ExistingPrice[] }

const tier = (price: Pick<PriceRow, "currency_code" | "min_quantity" | "max_quantity">) =>
  [price.currency_code, price.min_quantity ?? null, price.max_quantity ?? null]

/** Identifies a row's target price: SKU, currency and quantity range. */
export const priceKey = (row: Pick<PriceRow, "sku" | "currency_code" | "min_quantity" | "max_quantity">) =>
  JSON.stringify([row.sku, ...tier(row)])

const PRICE_FIELDS = ["id", "amount", "currency_code", "min_quantity", "max_quantity", "price_list_id", "rules_count"] as const

const toExisting = (price: any): ExistingPrice => ({
  id: price.id,
  amount: Number(price.amount),
  currency_code: String(price.currency_code).toLowerCase(),
  min_quantity: price.min_quantity ?? null,
  max_quantity: price.max_quantity ?? null,
  price_list_id: price.price_list_id ?? null,
  rules_count: price.rules_count ?? 0,
})

/**
 * Each SKU's variant and its prices: the base prices, and the prices the given list already holds.
 * A variant's `price_set.prices` holds only base prices, so list prices come from the Pricing Module.
 */
async function loadVariantPrices(skus: string[], priceListId: string | null, container: MedusaContainer) {
  const query = container.resolve(ContainerRegistrationKeys.QUERY)
  const { data } = await query.graph({
    entity: "product_variant",
    fields: ["id", "sku", "price_set.id", ...PRICE_FIELDS.map((field) => `price_set.prices.${field}`)],
    filters: { sku: skus },
  })
  const bySku = new Map<string, VariantPrices>()
  const skuByPriceSet = new Map<string, string>()
  for (const variant of data as any[]) {
    if (!variant.sku) continue
    const entry = bySku.get(variant.sku) ?? { variant_ids: [], price_set_id: null, prices: [] }
    entry.variant_ids.push(variant.id)
    entry.price_set_id = variant.price_set?.id ?? null
    entry.prices.push(...(variant.price_set?.prices ?? []).map(toExisting).filter(({ price_list_id }: ExistingPrice) => price_list_id === null))
    bySku.set(variant.sku, entry)
    if (variant.price_set?.id) skuByPriceSet.set(variant.price_set.id, variant.sku)
  }
  if (priceListId && skuByPriceSet.size) {
    const listPrices = await container.resolve(Modules.PRICING).listPrices(
      { price_list_id: [priceListId], price_set_id: [...skuByPriceSet.keys()] },
      { select: [...PRICE_FIELDS, "price_set_id"], take: null }
    )
    for (const price of listPrices as any[]) {
      bySku.get(skuByPriceSet.get(price.price_set_id) ?? "")?.prices.push(toExisting(price))
    }
  }
  return bySku
}

/** The unconditional price a row would replace in a list, or null: no price rules, same currency and quantity range. */
const sameTier = (prices: ExistingPrice[], row: PriceRow, priceListId: string | null) =>
  prices.filter((price) => price.price_list_id === priceListId && price.rules_count === 0
    && JSON.stringify(tier(price)) === JSON.stringify(tier(row)))

export type CurrentPrice = { list?: number; base?: number }

/**
 * For each row, the price currently in the list and the variant's base price in that currency.
 * Rows with an unknown or ambiguous SKU are left out: the root reports those itself.
 */
export async function currentPrices(rows: PriceRow[], priceListId: string | null, container: MedusaContainer) {
  const current = new Map<string, CurrentPrice>()
  if (!rows.length) return current
  const variants = await loadVariantPrices([...new Set(rows.map(({ sku }) => sku))], priceListId, container)
  for (const row of rows) {
    const variant = variants.get(row.sku)
    if (variant?.variant_ids.length !== 1) continue
    // A list that does not exist yet holds nothing. Without this, a null list ID would match the base price.
    const [list] = priceListId ? sameTier(variant.prices, row, priceListId) : []
    const [base] = sameTier(variant.prices, { ...row, min_quantity: null, max_quantity: null }, null)
    current.set(priceKey(row), { list: list?.amount, base: base?.amount })
  }
  return current
}

/**
 * Resolves the list a sync writes into: the one with the given ID, or the single list with the given title.
 * `id` is null when a titled list does not exist yet. Medusa does not keep titles unique, so more than one
 * match is an issue.
 */
export async function findPriceList(
  { price_list_id, price_list, target }: Pick<PriceSyncSnapshot, "price_list_id" | "price_list" | "target">,
  container: MedusaContainer
): Promise<{ id: string | null; issues: string[] }> {
  if (target === "base") return { id: null, issues: [] }
  const query = container.resolve(ContainerRegistrationKeys.QUERY)
  if (price_list_id) {
    const { data } = await query.graph({ entity: "price_list", fields: ["id"], filters: { id: price_list_id } })
    return data.length ? { id: price_list_id, issues: [] } : { id: null, issues: [`Price list "${price_list_id}" was not found`] }
  }
  if (!price_list) return { id: null, issues: ["Set a price list ID or a price list title"] }
  const { data } = await query.graph({ entity: "price_list", fields: ["id"], filters: { title: price_list.title } })
  if (data.length > 1) return { id: null, issues: [`${data.length} price lists are titled "${price_list.title}". Use the price list ID instead`] }
  return { id: (data[0] as { id: string } | undefined)?.id ?? null, issues: [] }
}

export async function planPriceSync(
  snapshot: PriceSyncSnapshot,
  container: MedusaContainer
): Promise<PriceSyncPlan> {
  const { rows } = snapshot
  const changes: PriceChange[] = []
  const issues: string[] = []
  const create: PriceSyncWrite["create"] = []
  const update: PriceSyncWrite["update"] = []
  const write: PriceSyncWrite = { id: null, create_list: null, create, update, delete: [], base_price_sets: [] }
  const base = snapshot.target === "base"

  const list = await findPriceList(snapshot, container)
  if (list.issues.length) return { changes, issues: list.issues, write }
  write.id = list.id
  if (!rows.length) return { changes, issues, write }

  const currencies = [...new Set(rows.map(({ currency_code }) => currency_code))]
  const known = new Set((await container.resolve(Modules.CURRENCY).listCurrencies({ code: currencies }, { select: ["code"] }))
    .map(({ code }) => code.toLowerCase()))
  for (const code of currencies.filter((code) => !known.has(code))) issues.push(`Unknown currency "${code}"`)

  const variants = await loadVariantPrices([...new Set(rows.map(({ sku }) => sku))], list.id, container)
  const targets = rows.flatMap((row) => {
    const variant = variants.get(row.sku)
    if (!known.has(row.currency_code)) return []
    if (variant?.variant_ids.length !== 1) {
      issues.push(`SKU "${row.sku}": ${variant ? "matches multiple variants" : "variant not found"}`)
      return []
    }
    if (base && !variant.price_set_id) {
      issues.push(`SKU "${row.sku}": the variant has no price set`)
      return []
    }
    const matches = base ? sameTier(variant.prices, row, null) : list.id ? sameTier(variant.prices, row, list.id) : []
    if (matches.length > 1) {
      issues.push(`SKU "${row.sku}": ${base ? "the variant has" : "the price list has"} ${matches.length} prices for ${row.currency_code.toUpperCase()} in this quantity range`)
      return []
    }
    return [{ row, variant_id: variant.variant_ids[0], price_set_id: variant.price_set_id, all: variant.prices, existing: matches[0] }]
  })
  if (issues.length) return { changes, issues, write }

  const priceSets = new Map<string, PriceSyncWrite["base_price_sets"][number]>()
  for (const { row, variant_id, price_set_id, all, existing } of targets) {
    const previous = existing?.amount ?? null
    const action = !existing ? "create" : previous === row.amount ? "unchanged" : "update"
    const price = { variant_id, currency_code: row.currency_code, amount: row.amount, min_quantity: row.min_quantity, max_quantity: row.max_quantity }
    if (base) {
      if (action !== "unchanged") {
        const set = priceSets.get(price_set_id!) ?? { id: price_set_id!, prices: [] }
        // Every existing base price goes in, so the update keeps the ones this feed does not mention.
        if (!priceSets.has(price_set_id!)) {
          set.prices = all.filter(({ price_list_id }) => price_list_id === null).map(({ id, amount, currency_code, min_quantity, max_quantity }) => ({ id, amount, currency_code, min_quantity, max_quantity }))
          priceSets.set(price_set_id!, set)
        }
        const entry = existing ? set.prices.find(({ id }) => id === existing.id)! : null
        if (entry) entry.amount = row.amount
        else set.prices.push({ amount: row.amount, currency_code: row.currency_code, min_quantity: row.min_quantity, max_quantity: row.max_quantity })
      }
    } else {
      if (action === "create") create.push(price)
      if (action === "update") update.push({ ...price, id: existing!.id })
    }
    changes.push({
      ...row, variant_id, price_id: existing?.id ?? null, previous_amount: previous,
      change_percent: previous ? Math.round(((row.amount - previous) / previous) * 10_000) / 100 : null,
      action,
    })
  }
  write.base_price_sets = [...priceSets.values()]
  if (!list.id && snapshot.price_list) {
    // The list does not exist yet: it is created with all of its prices in one go.
    write.create_list = { ...snapshot.price_list, prices: [...create] }
    write.create = []
  }
  return { changes, issues, write }
}
