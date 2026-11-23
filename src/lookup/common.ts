import { MedusaError } from "@medusajs/framework/utils"

/** Rounds to the currency's decimals, so 0.1 * 3 is 0.3 and not 0.30000000000000004. */
export const roundAmount = (amount: number, currency: string) => {
  let digits = 2
  try {
    digits = new Intl.NumberFormat("en", { style: "currency", currency: currency || "usd" }).resolvedOptions().maximumFractionDigits ?? 2
  } catch {
    // An unknown currency code keeps two decimals.
  }
  return Number(amount.toFixed(digits))
}

/** The names Medusa gives to amounts of an order and its items, which are in the currency's major unit. */
const MONEY_KEYS = new Set([
  "total", "subtotal", "tax_total", "original_total", "original_tax_total", "item_total", "item_subtotal", "item_tax_total",
  "original_item_total", "original_item_subtotal", "original_item_tax_total", "shipping_total", "shipping_subtotal", "shipping_tax_total",
  "original_shipping_total", "original_shipping_subtotal", "original_shipping_tax_total", "discount_total", "discount_subtotal", "discount_tax_total",
  "gift_card_total", "gift_card_tax_total", "credit_line_total", "unit_price", "compare_at_unit_price", "paid_total", "refunded_total",
  "pending_difference", "transaction_total", "current_order_total", "original_order_total", "accounting_total",
])

/**
 * An order as an agent or a flow should see it: amounts rounded to the currency's decimals, and the `raw_*` copies Medusa
 * keeps next to each amount ({ value, precision }) left out, since they only repeat it at a cost in size.
 */
export function tidyOrder<T>(record: T, currency?: string): T {
  if (Array.isArray(record)) return record.map((entry) => tidyOrder(entry, currency)) as T
  if (record === null || typeof record !== "object" || record instanceof Date) return record
  const source = record as Record<string, unknown>
  const code = typeof source.currency_code === "string" ? source.currency_code : currency
  const out: Record<string, unknown> = {}
  for (const [key, entry] of Object.entries(source)) {
    if (key.startsWith("raw_")) continue
    // Medusa's amounts are BigNumber objects. Copying one as a plain object would lose what turns it back into a number.
    const value = entry !== null && typeof entry === "object" && !(entry instanceof Date) && typeof (entry as { toJSON?: unknown }).toJSON === "function" ? (entry as { toJSON(): unknown }).toJSON() : entry
    // What a merchant stored in metadata is theirs: a field called total there is not an amount of the order.
    if (key === "metadata") { out[key] = value; continue }
    out[key] = typeof value === "number" && MONEY_KEYS.has(key) ? roundAmount(value, code ?? "usd") : tidyOrder(value, code)
  }
  return out as T
}

/** An ISO date or timestamp as a full timestamp, or empty. */
export function parseInstant(value: unknown, name: string, label: string): string {
  if (value === undefined || value === null || value === "") return ""
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}(T[\d:.]+(Z|[+-]\d{2}:\d{2})?)?$/.test(value.trim()) || Number.isNaN(Date.parse(value.trim()))) {
    throw new MedusaError(MedusaError.Types.INVALID_DATA, `${label}: ${name} must be a date such as 2026-11-01 or a timestamp such as 2026-11-01T00:00:00Z`)
  }
  return new Date(value.trim()).toISOString()
}
