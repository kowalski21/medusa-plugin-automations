import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { roundAmount } from "./common"

export type OrderFilters = {
  order_id?: string
  display_id?: number
  customer_email?: string
  customer_id?: string
  status?: string
  since?: string
  until?: string
  limit: number
}

/** Asking for an order-level total is what makes Medusa compute the totals, for the items too. */
export const ORDER_LOOKUP_FIELDS = [
  "id", "display_id", "status", "currency_code", "created_at", "email", "customer_id",
  "total", "tax_total", "discount_subtotal", "shipping_subtotal", "summary.paid_total", "summary.refunded_total",
  "items.id", "items.variant_id", "items.product_id", "items.variant_sku", "items.title", "items.quantity", "items.unit_price",
  "items.subtotal", "items.discount_subtotal", "items.tax_total", "items.total",
]

export type LookedUpOrder = ReturnType<typeof shapeOrder>

/** An order with the names a flow wants, and every amount in the currency's major unit, rounded to its decimals. */
export function shapeOrder(order: any) {
  const money = (value: unknown) => (value === undefined || value === null ? null : roundAmount(Number(value), order.currency_code))
  return {
    id: order.id as string,
    display_id: (order.display_id ?? null) as number | null,
    status: (order.status ?? null) as string | null,
    currency_code: (order.currency_code ?? null) as string | null,
    created_at: order.created_at ? new Date(order.created_at).toISOString() : null,
    email: (order.email ?? null) as string | null,
    customer_id: (order.customer_id ?? null) as string | null,
    items: (order.items ?? []).map((item: any) => ({
      id: item.id as string, variant_id: item.variant_id ?? null, product_id: item.product_id ?? null, sku: item.variant_sku ?? null, title: item.title ?? null,
      quantity: Number(item.quantity), unit_price: money(item.unit_price), subtotal: money(item.subtotal), discount: money(item.discount_subtotal),
      tax: money(item.tax_total), total: money(item.total),
    })),
    // Shipping and discount are before tax, so total = items - discount + tax + shipping with its tax.
    totals: {
      shipping: money(order.shipping_subtotal), discount: money(order.discount_subtotal), tax: money(order.tax_total), total: money(order.total),
      paid: money(order.summary?.paid_total), refunded: money(order.summary?.refunded_total),
    },
  }
}

/** The newest orders that match, with how many match in all. */
export async function findOrders(container: MedusaContainer, filters: OrderFilters) {
  const query = container.resolve(ContainerRegistrationKeys.QUERY)
  const where: Record<string, unknown> = {
    ...(filters.order_id ? { id: filters.order_id } : {}),
    ...(filters.display_id !== undefined ? { display_id: filters.display_id } : {}),
    ...(filters.customer_email ? { email: filters.customer_email } : {}),
    ...(filters.customer_id ? { customer_id: filters.customer_id } : {}),
    ...(filters.status ? { status: filters.status } : {}),
    ...(filters.since || filters.until ? { created_at: { ...(filters.since ? { $gte: filters.since } : {}), ...(filters.until ? { $lt: filters.until } : {}) } } : {}),
  }
  const { data, metadata } = await query.graph({
    entity: "order", fields: ORDER_LOOKUP_FIELDS, filters: where, pagination: { take: filters.limit, skip: 0, order: { created_at: "DESC", id: "DESC" } },
  } as any)
  return { orders: (data as any[]).map(shapeOrder), matching: Number(metadata?.count ?? data.length) }
}
