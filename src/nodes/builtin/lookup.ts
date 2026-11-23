import { MedusaError } from "@medusajs/framework/utils"
import { parseInstant } from "../../lookup/common"
import { findCustomers } from "../../lookup/customers"
import { findOrders } from "../../lookup/orders"
import type { NodeDefinition } from "../registry"

const STATUSES = ["any", "pending", "completed", "draft", "archived", "canceled", "requires_action"]
const DEFAULT_LIMIT = 20
const MAX_LIMIT = 100
const MAX_LIMIT_WITH_ORDERS = 50

const invalid = (label: string, message: string): never => {
  throw new MedusaError(MedusaError.Types.INVALID_DATA, `${label}: ${message}`)
}

/**
 * A key that was set but came out empty (an expression such as {{ $trigger.data.email }} with no email) must fail. The runner
 * drops a parameter whose expression has no value, so the lookup would lose that filter and return somebody else's orders.
 * The identifying keys are therefore `deferred`: they arrive as written and are evaluated here, where "not set" and
 * "set to nothing" can be told apart.
 */
function identifier(label: string, args: { parameters: Record<string, unknown>; evaluate?: (expression: unknown) => unknown }, name: string): string {
  const written = args.parameters[name]
  if (written === undefined) return ""
  const value = args.evaluate ? args.evaluate(written) : written
  if (value === undefined || value === null || (typeof value === "string" ? !value.trim() : typeof value === "object")) {
    return invalid(label, `${name} is set but empty. Remove it, or make sure its expression has a value`)
  }
  return String(value).trim()
}

function limitOf(label: string, value: unknown, max: number): number {
  const limit = value === undefined || value === "" || value === null ? DEFAULT_LIMIT : Number(value)
  if (!Number.isInteger(limit) || limit < 1 || limit > max) return invalid(label, `limit must be a whole number from 1 to ${max}`)
  return limit
}

type OrderLookupParameters = {
  order_id?: string; display_id?: number | string; customer_email?: string; customer_id?: string
  status?: string; since?: string; until?: string; limit?: number
}

export const orderLookupNode: NodeDefinition<OrderLookupParameters> = {
  type: "order_lookup",
  label: "Find Orders",
  description: "Finds orders by id, order number, customer email or customer, newest first, with items and Medusa's own totals (discounts, tax, shipping, paid and refunded).",
  outputs: ["found", "not_found"],
  deferred: ["order_id", "display_id", "customer_email", "customer_id"],
  parameters: {
    type: "object",
    properties: {
      order_id: { type: "string", title: "Order ID", description: "Such as ={{ $json.order_id }}." },
      display_id: { type: ["integer", "string"], title: "Order number", description: "The number the customer sees, such as 1042." },
      customer_email: { type: "string", title: "Customer email" },
      customer_id: { type: "string", title: "Customer ID" },
      status: { enum: STATUSES, default: "any", "x-show-default": true, title: "Order status" },
      since: { type: "string", title: "Created since", description: "A date such as 2026-11-01, or a timestamp. Included." },
      until: { type: "string", title: "Created before", description: "Not included." },
      limit: { type: "integer", default: DEFAULT_LIMIT, title: "Maximum orders", description: `Up to ${MAX_LIMIT}.` },
    },
  },
  check: ({ status, since, until, limit }) => {
    const errors: string[] = []
    if (typeof status === "string" && !status.startsWith("=") && !STATUSES.includes(status)) errors.push(`parameters.status: use one of ${STATUSES.join(", ")}`)
    if (typeof limit === "number" && (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT)) errors.push(`parameters.limit: use a whole number from 1 to ${MAX_LIMIT}`)
    for (const [name, value] of [["since", since], ["until", until]] as const) {
      if (typeof value === "string" && !value.startsWith("=") && value.trim()) {
        try { parseInstant(value, name, "order_lookup") } catch { errors.push(`parameters.${name}: use a date such as 2026-11-01`) }
      }
    }
    return errors
  },
  execute: async (args) => {
    const { parameters, container } = args
    const label = "order_lookup"
    const display = identifier(label, args, "display_id")
    if (display && !/^\d+$/.test(display)) return invalid(label, "order number must be a whole number")
    const email = identifier(label, args, "customer_email").toLowerCase()
    const status = parameters.status ?? "any"
    if (!STATUSES.includes(status)) return invalid(label, `status must be one of ${STATUSES.join(", ")}`)
    const since = parseInstant(parameters.since, "since", label)
    const until = parseInstant(parameters.until, "until", label)
    if (since && until && until <= since) return invalid(label, "created before must be later than created since")
    const { orders, matching } = await findOrders(container, {
      order_id: identifier(label, args, "order_id") || undefined, display_id: display ? Number(display) : undefined,
      customer_email: email || undefined, customer_id: identifier(label, args, "customer_id") || undefined,
      status: status === "any" ? "" : status, since, until, limit: limitOf(label, parameters.limit, MAX_LIMIT),
    })
    return {
      branch: orders.length ? "found" : "not_found",
      output: { count: orders.length, matching, order: orders[0] ?? null, orders },
      logs: [`${orders.length} of ${matching} matching order(s)`],
    }
  },
}

type CustomerLookupParameters = { customer_id?: string; email?: string; include_order_summary?: boolean; limit?: number }

export const customerLookupNode: NodeDefinition<CustomerLookupParameters> = {
  type: "customer_lookup",
  label: "Find Customers",
  description: "Finds customers by id or email, newest first, with their groups and, if asked, what they have bought.",
  outputs: ["found", "not_found"],
  deferred: ["customer_id", "email"],
  parameters: {
    type: "object",
    properties: {
      customer_id: { type: "string", title: "Customer ID" },
      email: { type: "string", title: "Email", description: "Such as ={{ $json.email }}. Matched exactly, ignoring capital letters." },
      include_order_summary: { type: "boolean", default: false, title: "Include what they bought", description: "Adds order_summary: the number of orders and the amount spent per currency, from their orders that are not canceled, and the first and last order dates. Only orders placed while signed in count. If a customer has more than 2,000 orders it says so instead of giving a partial total." },
      limit: { type: "integer", default: DEFAULT_LIMIT, title: "Maximum customers", description: `Up to ${MAX_LIMIT}, or ${MAX_LIMIT_WITH_ORDERS} with the order summary.` },
    },
  },
  check: ({ limit, include_order_summary }) => {
    const max = include_order_summary === true ? MAX_LIMIT_WITH_ORDERS : MAX_LIMIT
    return typeof limit === "number" && (!Number.isInteger(limit) || limit < 1 || limit > max) ? [`parameters.limit: use a whole number from 1 to ${max}`] : []
  },
  execute: async (args) => {
    const { parameters, container } = args
    const label = "customer_lookup"
    const includeOrders = parameters.include_order_summary === true
    const { customers, matching } = await findCustomers(container, {
      customer_id: identifier(label, args, "customer_id") || undefined, email: identifier(label, args, "email").toLowerCase() || undefined,
      limit: limitOf(label, parameters.limit, includeOrders ? MAX_LIMIT_WITH_ORDERS : MAX_LIMIT), includeOrders,
    })
    return {
      branch: customers.length ? "found" : "not_found",
      output: { count: customers.length, matching, customer: customers[0] ?? null, customers },
      logs: [`${customers.length} of ${matching} matching customer(s)`],
    }
  },
}
