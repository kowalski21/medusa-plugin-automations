import { MedusaError } from "@medusajs/framework/utils"
import { readOrders } from "../../export/orders"
import type { NodeDefinition } from "../registry"
import { DEFAULT_MAX_ROWS, exportPorts, MAX_ROWS_LIMIT, sendExport } from "./catalog-export"

const invalid = (message: string): never => {
  throw new MedusaError(MedusaError.Types.INVALID_DATA, `order_export: ${message}`)
}

const STATUSES = ["any", "pending", "completed", "draft", "archived", "canceled", "requires_action"]

type OrderExportParameters = {
  since?: string
  until?: string
  status?: string
  include_email?: boolean
  max_rows?: number
  filename?: string
}

/** An ISO date or timestamp, or empty. */
const timestamp = (value: unknown, name: string) => {
  if (value === undefined || value === null || value === "") return ""
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}(T[\d:.]+(Z|[+-]\d{2}:\d{2})?)?$/.test(value.trim()) || Number.isNaN(Date.parse(value.trim()))) {
    return invalid(`${name} must be a date such as 2026-11-01 or a timestamp such as 2026-11-01T00:00:00Z`)
  }
  return new Date(value.trim()).toISOString()
}

export const orderExportNode: NodeDefinition<OrderExportParameters> = {
  type: "order_export",
  label: "Order Export",
  description: "Writes orders, one row per line item, to a file in CSV or JSON and sends it to one or more destinations. Uses the same Format and Destination nodes as Catalog Export.",
  outputs: ["exported", "rejected"],
  attachmentPorts: exportPorts,
  parameters: {
    type: "object",
    properties: {
      since: { type: "string", title: "Created since", description: "Orders created at or after this date or timestamp, such as 2026-11-01 or ={{ $trigger.data.since }}. Empty for no start." },
      until: { type: "string", title: "Created before", description: "Orders created before this date or timestamp. Not included, so back-to-back exports never repeat an order." },
      status: { enum: STATUSES, default: "any", "x-show-default": true, title: "Order status" },
      include_email: { type: "boolean", default: false, title: "Include customer email", description: "Off by default: the file leaves Medusa, and an email address is personal data." },
      max_rows: { type: "integer", default: DEFAULT_MAX_ROWS, title: "Maximum rows", description: `One row per line item. The export is rejected, not cut short, if there are more. Up to ${MAX_ROWS_LIMIT}.` },
      filename: { type: "string", title: "File name", description: "Without the extension. Defaults to order-export and the time." },
    },
  },
  check: ({ max_rows, filename, since, until }) => {
    const errors: string[] = []
    if (typeof max_rows === "number" && (!Number.isInteger(max_rows) || max_rows < 1 || max_rows > MAX_ROWS_LIMIT)) {
      errors.push(`parameters.max_rows: use a whole number from 1 to ${MAX_ROWS_LIMIT}`)
    }
    if (typeof filename === "string" && /[\\/\0]/.test(filename)) errors.push("parameters.filename: must not contain slashes")
    for (const [name, value] of [["since", since], ["until", until]] as const) {
      if (typeof value === "string" && !value.startsWith("=") && value.trim()) {
        try { timestamp(value, name) } catch (error) { errors.push(`parameters.${name}: use a date such as 2026-11-01`) }
      }
    }
    return errors
  },
  execute: async ({ parameters, container, signal, runAttachments }) => {
    const status = parameters.status ?? "any"
    if (!STATUSES.includes(status)) return invalid(`status must be one of ${STATUSES.join(", ")}`)
    const maxRows = parameters.max_rows === undefined ? DEFAULT_MAX_ROWS : parameters.max_rows
    if (!Number.isInteger(maxRows) || maxRows < 1 || maxRows > MAX_ROWS_LIMIT) return invalid(`maximum rows must be a whole number from 1 to ${MAX_ROWS_LIMIT}`)
    const since = timestamp(parameters.since, "since")
    const until = timestamp(parameters.until, "until")
    if (since && until && until <= since) return invalid("created before must be later than created since")
    const base = (parameters.filename ?? "").trim()
    if (/[\\/\0]/.test(base)) return invalid("file name must not contain slashes")
    if (!runAttachments) return invalid("attach a format and a destination")

    const result = await readOrders(container, { since, until, status: status === "any" ? "" : status, includeEmail: parameters.include_email === true, maxRows })
    if ("tooMany" in result) {
      return {
        branch: "rejected", output: { status: "rejected", issues: [`There are more than ${maxRows} order line items. Narrow the dates, or raise the maximum rows, up to ${MAX_ROWS_LIMIT}`] },
        logs: ["Rejected order export: too many rows"],
      }
    }
    signal?.throwIfAborted()
    return sendExport(runAttachments, {
      base, defaultName: "order-export", columns: result.columns, rows: result.rows,
      label: `${result.rows.length} line item row(s) of ${result.orders} order(s)`, counts: { orders: result.orders },
    })
  },
}
