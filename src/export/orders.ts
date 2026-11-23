import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import type { CatalogRow } from "./catalog"

export type OrderExportOptions = {
  /** ISO timestamps. `since` is included, `until` is not, so consecutive exports never overlap. */
  since: string
  until: string
  status: string
  includeEmail: boolean
  maxRows: number
}

export const ORDER_COLUMNS = ["order_id", "display_id", "created_at", "status", "currency_code", "sku", "item_title", "quantity", "unit_price", "line_subtotal"]

const PAGE_SIZE = 100

/** Rounds to the currency's decimals, so 0.1 * 3 is 0.3 and not 0.30000000000000004. */
const round = (amount: number, currency: string) => {
  let digits = 2
  try {
    digits = new Intl.NumberFormat("en", { style: "currency", currency: currency || "usd" }).resolvedOptions().maximumFractionDigits ?? 2
  } catch {
    // An unknown currency code keeps two decimals.
  }
  return Number(amount.toFixed(digits))
}

/**
 * Reads orders a page at a time, oldest first, and writes one row per line item. Amounts are in the
 * currency's major unit. `line_subtotal` is the unit price times the quantity: it leaves out discounts, shipping and tax, which Medusa
 * computes only for a full order retrieval. An order without items gets one row with blank item fields. Returns
 * `{ tooMany: true }` as soon as the rows pass `maxRows`, instead of cutting the export short.
 */
export async function readOrders(container: MedusaContainer, options: OrderExportOptions) {
  const query = container.resolve(ContainerRegistrationKeys.QUERY)
  const columns = options.includeEmail ? [...ORDER_COLUMNS.slice(0, 4), "email", ...ORDER_COLUMNS.slice(4)] : ORDER_COLUMNS
  const filters: Record<string, unknown> = {
    ...(options.status ? { status: options.status } : {}),
    ...(options.since || options.until ? { created_at: { ...(options.since ? { $gte: options.since } : {}), ...(options.until ? { $lt: options.until } : {}) } } : {}),
  }
  const fields = ["id", "display_id", "created_at", "status", "currency_code", ...(options.includeEmail ? ["email"] : []),
    "items.variant_sku", "items.title", "items.quantity", "items.unit_price"]
  const rows: CatalogRow[] = []
  let orders = 0
  for (let skip = 0; ; skip += PAGE_SIZE) {
    const { data } = await query.graph({ entity: "order", fields, filters, pagination: { skip, take: PAGE_SIZE, order: { created_at: "ASC", id: "ASC" } } })
    for (const order of data as any[]) {
      orders += 1
      for (const item of order.items?.length ? order.items : [{}]) {
        rows.push({
          order_id: order.id, display_id: order.display_id ?? "", created_at: order.created_at ? new Date(order.created_at).toISOString() : "",
          status: order.status ?? "", ...(options.includeEmail ? { email: order.email ?? "" } : {}), currency_code: order.currency_code ?? "",
          sku: item.variant_sku ?? "", item_title: item.title ?? "", quantity: item.quantity ?? "",
          unit_price: item.unit_price === undefined || item.unit_price === null ? "" : Number(item.unit_price),
          line_subtotal: item.unit_price === undefined || item.unit_price === null || item.quantity === undefined ? "" : round(Number(item.unit_price) * Number(item.quantity), order.currency_code),
        })
        if (rows.length > options.maxRows) return { tooMany: true as const }
      }
    }
    if (data.length < PAGE_SIZE) break
  }
  return { columns, rows, orders }
}
