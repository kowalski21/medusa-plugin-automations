import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"

/** One export row per variant. A product without variants gets one row with blank variant fields. */
export type CatalogRow = Record<string, string | number>

export type CatalogExport = {
  columns: string[]
  rows: CatalogRow[]
  products: number
}

export type CatalogExportOptions = {
  /** Only products with this status; empty for all. */
  status: string
  /** Lowercase currency codes whose base price becomes a `price_<code>` column. */
  currencies: string[]
  maxRows: number
}

/** Columns every row has, in the same names Product Mapping reads by default, so an export can be imported again. */
export const FIXED_COLUMNS = ["handle", "title", "description", "status", "sku", "variant_title"]

const PAGE_SIZE = 100

const baseAmount = (prices: any[], currency: string) => {
  const price = prices.find((entry) => entry.price_list_id == null && entry.currency_code?.toLowerCase() === currency
    && entry.min_quantity == null && entry.max_quantity == null && (entry.rules_count ?? 0) === 0)
  return price ? Number(price.amount) : ""
}

/**
 * Reads the catalog a page at a time. Returns `{ tooMany: true }` as soon as the rows pass `maxRows`,
 * so a huge catalog fails fast instead of being cut off without notice.
 */
export async function readCatalog(
  container: MedusaContainer,
  { status, currencies, maxRows }: CatalogExportOptions
): Promise<CatalogExport | { tooMany: true }> {
  const query = container.resolve(ContainerRegistrationKeys.QUERY)
  const fields = [
    "id", "handle", "title", "description", "status",
    "variants.sku", "variants.title", "variants.options.value", "variants.options.option.title",
    ...(currencies.length ? ["variants.price_set.prices.amount", "variants.price_set.prices.currency_code", "variants.price_set.prices.price_list_id",
      "variants.price_set.prices.min_quantity", "variants.price_set.prices.max_quantity", "variants.price_set.prices.rules_count"] : []),
  ]
  const rows: CatalogRow[] = []
  const optionColumns: string[] = []
  let products = 0
  for (let skip = 0; ; skip += PAGE_SIZE) {
    const { data } = await query.graph({
      entity: "product", fields, filters: status ? { status } : {}, pagination: { skip, take: PAGE_SIZE, order: { handle: "ASC" } },
    })
    for (const product of data as any[]) {
      products += 1
      const variants = [...(product.variants ?? [])].sort((a, b) => String(a.sku ?? "").localeCompare(String(b.sku ?? "")))
      for (const variant of variants.length ? variants : [{}]) {
        const row: CatalogRow = {
          handle: product.handle ?? "", title: product.title ?? "", description: product.description ?? "", status: product.status ?? "",
          sku: variant.sku ?? "", variant_title: variant.title ?? "",
        }
        for (const option of variant.options ?? []) {
          const name = String(option.option?.title ?? "")
          if (!name) continue
          // An option named like a fixed column would overwrite it.
          const column = FIXED_COLUMNS.includes(name) ? `${name} (option)` : name
          if (!optionColumns.includes(column)) optionColumns.push(column)
          row[column] = option.value ?? ""
        }
        for (const currency of currencies) row[`price_${currency}`] = baseAmount(variant.price_set?.prices ?? [], currency)
        rows.push(row)
        if (rows.length > maxRows) return { tooMany: true }
      }
    }
    if (data.length < PAGE_SIZE) break
  }
  const columns = [...FIXED_COLUMNS, ...optionColumns, ...currencies.map((currency) => `price_${currency}`)]
  for (const row of rows) for (const column of columns) row[column] ??= ""
  return { columns, rows, products }
}
