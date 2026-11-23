import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { roundAmount } from "./common"

export type CustomerFilters = { customer_id?: string; email?: string; limit: number; includeOrders: boolean }

const PAGE = 200
/** More orders than this are not added up: a partial total would read as the real one. */
export const MAX_ORDERS_SCANNED = 2000

/** What a customer has bought, per currency, from their non-canceled orders. `complete` is false when there were too many to add up. */
export async function summarizeOrders(container: MedusaContainer, customerId: string) {
  const query = container.resolve(ContainerRegistrationKeys.QUERY)
  const byCurrency = new Map<string, { orders: number; total_spent: number }>()
  let scanned = 0
  let first = null as string | null
  let last = null as string | null
  let counted = 0
  for (let skip = 0; ; skip += PAGE) {
    const { data } = await query.graph({
      entity: "order", fields: ["id", "status", "currency_code", "created_at", "total"], filters: { customer_id: customerId },
      pagination: { skip, take: PAGE, order: { created_at: "ASC", id: "ASC" } },
    } as any)
    for (const order of data as any[]) {
      scanned += 1
      if (order.status === "canceled") continue
      const currency = String(order.currency_code ?? "")
      const entry = byCurrency.get(currency) ?? { orders: 0, total_spent: 0 }
      entry.orders += 1
      entry.total_spent += Number(order.total) || 0
      byCurrency.set(currency, entry)
      counted += 1
      const at = order.created_at ? new Date(order.created_at).toISOString() : null
      if (at) { first = first && first < at ? first : at; last = last && last > at ? last : at }
    }
    if (scanned > MAX_ORDERS_SCANNED) return { complete: false as const, scanned: MAX_ORDERS_SCANNED }
    if (data.length < PAGE) break
  }
  return {
    complete: true as const, orders: counted, first_order_at: first, last_order_at: last,
    // Currencies are never added together.
    by_currency: [...byCurrency].map(([currency_code, entry]) => ({ currency_code, orders: entry.orders, total_spent: roundAmount(entry.total_spent, currency_code) })),
  }
}

/** Customers that match, with their groups and, if asked, what they have bought. */
export async function findCustomers(container: MedusaContainer, filters: CustomerFilters) {
  const query = container.resolve(ContainerRegistrationKeys.QUERY)
  const where: Record<string, unknown> = { ...(filters.customer_id ? { id: filters.customer_id } : {}), ...(filters.email ? { email: filters.email } : {}) }
  const { data, metadata } = await query.graph({
    entity: "customer", fields: ["id", "email", "first_name", "last_name", "phone", "company_name", "has_account", "created_at", "groups.id", "groups.name"],
    filters: where, pagination: { take: filters.limit, skip: 0, order: { created_at: "DESC", id: "DESC" } },
  } as any)
  const customers: Record<string, unknown>[] = []
  for (const customer of data as any[]) {
    customers.push({
      id: customer.id as string, email: (customer.email ?? null) as string | null, first_name: customer.first_name ?? null, last_name: customer.last_name ?? null,
      phone: customer.phone ?? null, company_name: customer.company_name ?? null, has_account: Boolean(customer.has_account),
      created_at: customer.created_at ? new Date(customer.created_at).toISOString() : null,
      groups: (customer.groups ?? []).map((group: any) => ({ id: group.id as string, name: group.name as string })),
      ...(filters.includeOrders ? { order_summary: await summarizeOrders(container, customer.id) } : {}),
    })
  }
  return { customers, matching: Number(metadata?.count ?? data.length) }
}
