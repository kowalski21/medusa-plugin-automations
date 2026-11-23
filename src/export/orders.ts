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

export const ORDER_COLUMNS = ["order_id", "display_id", "created_at", "status", "currency_code", "sku", "item_title", "quantity", "unit_price",
  "line_subtotal", "line_discount", "line_tax", "line_total", "order_shipping", "order_discount", "order_tax", "order_total", "order_paid", "order_refunded"]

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
 * currency's major unit and rounded to its decimals. Per line: `line_subtotal` (unit price times quantity),
 * `line_discount` (before tax), `line_tax` and `line_total` (subtotal minus discount plus tax). Per order, on its
 * first row only: shipping (before tax), discount, tax, the order total, and what was paid and refunded (from the order's transactions). An order without items gets one row with blank item fields. Returns
 * `{ tooMany: true }` as soon as the rows pass `maxRows`, instead of cutting the export short.
 */
export async function readOrders(container: MedusaContainer, options: OrderExportOptions) {
  const query = container.resolve(ContainerRegistrationKeys.QUERY)
  const columns = options.includeEmail ? [...ORDER_COLUMNS.slice(0, 4), "email", ...ORDER_COLUMNS.slice(4)] : ORDER_COLUMNS
  const filters: Record<string, unknown> = {
    ...(options.status ? { status: options.status } : {}),
    ...(options.since || options.until ? { created_at: { ...(options.since ? { $gte: options.since } : {}), ...(options.until ? { $lt: options.until } : {}) } } : {}),
  }
  // Asking for an order-level total is what makes Medusa compute the totals, for the items too.
  const fields = ["id", "display_id", "created_at", "status", "currency_code", ...(options.includeEmail ? ["email"] : []),
    "total", "tax_total", "discount_subtotal", "shipping_subtotal", "summary.paid_total", "summary.refunded_total",
    "items.variant_sku", "items.title", "items.quantity", "items.unit_price", "items.subtotal", "items.discount_subtotal", "items.tax_total", "items.total"]
  const rows: CatalogRow[] = []
  let orders = 0
  for (let skip = 0; ; skip += PAGE_SIZE) {
    const { data } = await query.graph({ entity: "order", fields, filters, pagination: { skip, take: PAGE_SIZE, order: { created_at: "ASC", id: "ASC" } } })
    for (const order of data as any[]) {
      orders += 1
      const amount = (value: unknown) => value === undefined || value === null ? "" : round(Number(value), order.currency_code)
      const items = order.items?.length ? order.items : [{}]
      items.forEach((item: any, index: number) => {
        // Order-level amounts are on the first row of an order only, so adding up a column never counts them twice.
        const first = index === 0
        rows.push({
          order_id: order.id, display_id: order.display_id ?? "", created_at: order.created_at ? new Date(order.created_at).toISOString() : "",
          status: order.status ?? "", ...(options.includeEmail ? { email: order.email ?? "" } : {}), currency_code: order.currency_code ?? "",
          sku: item.variant_sku ?? "", item_title: item.title ?? "", quantity: item.quantity ?? "", unit_price: amount(item.unit_price),
          line_subtotal: amount(item.subtotal), line_discount: amount(item.discount_subtotal), line_tax: amount(item.tax_total), line_total: amount(item.total),
          order_shipping: first ? amount(order.shipping_subtotal) : "", order_discount: first ? amount(order.discount_subtotal) : "",
          order_tax: first ? amount(order.tax_total) : "", order_total: first ? amount(order.total) : "",
          order_paid: first ? amount(order.summary?.paid_total) : "", order_refunded: first ? amount(order.summary?.refunded_total) : "",
        })
      })
      if (rows.length > options.maxRows) return { tooMany: true as const }
    }
    if (data.length < PAGE_SIZE) break
  }
  return { columns, rows, orders }
}
