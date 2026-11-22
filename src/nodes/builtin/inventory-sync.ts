import { randomUUID } from "node:crypto"
import { Modules, MedusaError } from "@medusajs/framework/utils"
import { inventorySyncHash, planInventorySync, type InventorySyncSnapshot } from "../../inventory-sync/plan"
import { INVENTORY_SYNC_WORKFLOW_ID } from "../../types"
import type { InventorySyncResult } from "../../workflows/inventory-sync"
import "../../workflows/inventory-sync"
import { isExpression } from "../../expression"
import type { NodeDefinition, NodeExecuteArgs } from "../registry"
import { parseCsv } from "./csv"
import { httpRequestNode } from "./http-request"
import { getPath, isObject } from "./list-helpers"

const MAX_ROWS = 100
const MAX_IDENTIFIER_LENGTH = 128
const MAX_CSV_BYTES = 1_000_000

type InventorySyncParameters = {
  operation?: "preview" | "apply"
  import_id?: string
  preview_token?: string
  source: {
    operation: "csv" | "erp"
    text?: string
    delimiter?: string
    url?: string
    rows_path?: string
  }
  mapping: {
    sku_field?: string
    warehouse_field?: string
    quantity_field?: string
    stock_location_id?: string
    warehouses?: Record<string, string>
  }
  validation?: {
    allow_create?: boolean
    max_stocked_quantity?: number
  }
  credential?: string
}

const invalid = (message: string): never => {
  throw new MedusaError(MedusaError.Types.INVALID_DATA, `inventory_sync: ${message}`)
}

const identifier = (value: unknown) =>
  typeof value === "string" && value.trim().length <= MAX_IDENTIFIER_LENGTH ? value.trim() : ""

const quantity = (value: unknown) => {
  const parsed = typeof value === "string" && /^\d+$/.test(value.trim()) ? Number(value) : value
  return typeof parsed === "number" && Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : undefined
}

async function sourceRows(args: NodeExecuteArgs<InventorySyncParameters>) {
  const { parameters, input } = args
  const source = parameters.source
  if (source.operation === "csv") {
    const text = source.text === "" ? input : source.text ?? input
    if (typeof text !== "string" || Buffer.byteLength(text) > MAX_CSV_BYTES) {
      return invalid("CSV source needs text smaller than 1 MB")
    }
    const delimiter = source.delimiter ?? ","
    if (typeof delimiter !== "string" || delimiter.length !== 1 || /["\r\n]/.test(delimiter)) {
      return invalid("CSV delimiter must be one character other than a quote or line break")
    }
    const [columns = [], ...records] = parseCsv(text, delimiter)
    if (columns.some((name) => !name.trim()) || new Set(columns).size !== columns.length) {
      return invalid("CSV header needs a unique name for every column")
    }
    if (records.length > MAX_ROWS) return invalid(`the source must return up to ${MAX_ROWS} stock rows`)
    return records.map((record, index) => {
      if (record.length !== columns.length) return invalid(`CSV data row ${index + 1} does not match the header column count`)
      return Object.fromEntries(columns.map((name, column) => [name, record[column]]))
    })
  }
  if (source.operation === "erp") {
    if (source.rows_path !== undefined && typeof source.rows_path !== "string") invalid("ERP rows path must be text")
    const response = await httpRequestNode.execute({
      ...args,
      parameters: { url: source.url, credential: parameters.credential, method: "GET" },
    })
    const { body } = response.output as { body: unknown }
    return source.rows_path ? getPath(body, source.rows_path) : body
  }
  return invalid("choose a CSV or ERP source")
}

function normalizeRows(
  rows: unknown,
  { source, mapping, validation }: InventorySyncParameters
): { snapshot: InventorySyncSnapshot; issues: string[] } {
  if (!Array.isArray(rows) || rows.length > MAX_ROWS) {
    return invalid(`the source must return a list of up to ${MAX_ROWS} stock rows`)
  }
  const singleLocation = identifier(mapping.stock_location_id)
  const warehouses = mapping.warehouses
  if (Boolean(singleLocation) === Boolean(isObject(warehouses) && Object.keys(warehouses).length)) {
    return invalid("set either a stock location ID or a warehouse map")
  }
  if (warehouses !== undefined && !isObject(warehouses)) invalid("the warehouse map must be an object")
  if (validation !== undefined && !isObject(validation)) invalid("validation must be an object")
  if (validation?.allow_create !== undefined && typeof validation.allow_create !== "boolean") {
    invalid("create missing inventory levels must be true or false")
  }
  const max = validation?.max_stocked_quantity === undefined
    ? Number.MAX_SAFE_INTEGER
    : quantity(validation.max_stocked_quantity) ?? invalid("maximum stocked quantity must be a non-negative whole number")
  const fields = [mapping.sku_field ?? "sku", mapping.warehouse_field ?? "warehouse", mapping.quantity_field ?? "quantity"]
  if (fields.some((field) => !identifier(field))) invalid("mapping field names must be nonempty text")
  const read = (row: Record<string, unknown>, field: string) => source.operation === "csv"
    ? Object.hasOwn(row, field) ? row[field] : undefined
    : getPath(row, field)
  const [skuField, warehouseField, quantityField] = fields
  const issues: string[] = []
  const stockByTarget = new Map<string, InventorySyncSnapshot["rows"][number]>()
  for (const [index, row] of rows.entries()) {
    const at = `Row ${index + 1}`
    if (!isObject(row)) {
      issues.push(`${at}: expected a stock record`)
      continue
    }
    const sku = identifier(read(row, skuField))
    const warehouse = identifier(read(row, warehouseField))
    const location = singleLocation || (warehouse && warehouses && Object.hasOwn(warehouses, warehouse)
      ? identifier(warehouses[warehouse])
      : "")
    const stocked = quantity(read(row, quantityField))
    const key = JSON.stringify([sku, location])
    if (!sku) issues.push(`${at}: missing or invalid SKU`)
    else if (!location) issues.push(`${at}: warehouse "${warehouse}" has no stock location mapping`)
    else if (stocked === undefined || stocked > max) issues.push(`${at}: stocked quantity must be a non-negative whole number at or below ${max}`)
    else if (stockByTarget.has(key)) issues.push(`${at}: duplicate SKU "${sku}" at "${location}"`)
    else {
      stockByTarget.set(key, { sku, location_id: location, stocked_quantity: stocked })
    }
  }
  const sortedRows = [...stockByTarget.keys()].sort().map((key) => stockByTarget.get(key)!)
  return { snapshot: { rows: sortedRows, allow_create: validation?.allow_create === true }, issues }
}

const csvOnly = { "x-operations": ["csv"] }
const erpOnly = { "x-operations": ["erp"] }
const applyOnly = { "x-operations": ["apply"] }

export const inventorySyncNode: NodeDefinition<InventorySyncParameters> = {
  type: "inventory_sync",
  label: "Inventory Sync",
  description: "Preview or apply a snapshot of stocked quantities from CSV or an ERP JSON feed.",
  outputs: ["preview", "applied", "rejected"],
  parameters: {
    type: "object",
    required: ["source", "mapping"],
    properties: {
      operation: { enum: ["preview", "apply"], default: "preview", "x-show-default": true },
      source: {
        title: "Source",
        type: "object",
        required: ["operation"],
        properties: {
          operation: { title: "Source type", enum: ["csv", "erp"], "x-enum-labels": { csv: "CSV", erp: "ERP JSON feed" } },
          text: { ...csvOnly, "x-textarea": true, title: "CSV text", type: "string", description: "Header row required. Leave blank to use incoming text." },
          delimiter: { ...csvOnly, type: "string", description: "Defaults to a comma." },
          url: { ...erpOnly, "x-show-for-operations": ["erp"], title: "Feed URL", type: "string", description: "GET endpoint returning a JSON array or an object containing the array." },
          rows_path: { ...erpOnly, title: "Rows path", type: "string", description: "Dot path to the array, such as data.items. Leave blank for a top-level array." },
        },
      },
      credential: { type: "string", "x-credential": true, title: "ERP credential", description: "Optional saved HTTP credential for the ERP feed." },
      mapping: {
        title: "Mapping",
        type: "object",
        properties: {
          sku_field: { type: "string", default: "sku", "x-show-default": true, title: "SKU field" },
          quantity_field: { type: "string", default: "quantity", "x-show-default": true, title: "Quantity field" },
          warehouse_field: { type: "string", default: "warehouse", title: "Warehouse field" },
          stock_location_id: { type: "string", "x-show-default": true, title: "Stock location ID", description: "Send all rows to one location. Choose this or a Warehouse map." },
          warehouses: { type: "object", "x-show-default": true, additionalProperties: { type: "string" }, title: "Warehouse map", description: "Map external warehouse codes to Medusa stock location IDs." },
        },
      },
      validation: {
        title: "Validation",
        type: "object",
        "x-show-default": true,
        properties: {
          allow_create: { type: "boolean", default: false, "x-show-default": true, title: "Create missing inventory levels" },
          max_stocked_quantity: { type: "number", title: "Maximum stocked quantity", description: "Optional upper bound per row." },
        },
      },
      import_id: { ...applyOnly, "x-show-for-operations": ["apply"], title: "Import ID", type: "string", description: "Stable identifier for this feed snapshot. Reuse the ID when retrying." },
      preview_token: { ...applyOnly, title: "Preview token", type: "string", description: "Optional token from a preview. Rejects the apply if the preview has changed." },
    },
  },
  check: (parameters) => {
    const { operation, source, mapping, import_id } = parameters
    const errors: string[] = []
    if (operation === "apply" && !isExpression(import_id) && !identifier(import_id)) errors.push("parameters.import_id: an import ID is required for apply")
    if (source?.operation === "erp" && !(typeof source.url === "string" && source.url.trim())) errors.push("parameters.source.url: an ERP feed URL is required")
    const hasWarehouseMap = mapping && (isExpression(mapping.warehouses)
      || (isObject(mapping.warehouses) && Object.keys(mapping.warehouses).length > 0))
    if (isObject(mapping) && Boolean(mapping.stock_location_id) === Boolean(hasWarehouseMap)) {
      errors.push("parameters.mapping: choose either a stock location ID or a warehouse map")
    }
    return errors
  },
  execute: async (args) => {
    const { parameters, container, automation, signal } = args
    const { operation = "preview", source, mapping, preview_token } = parameters
    if (operation !== "preview" && operation !== "apply") return invalid("choose Preview or Apply")
    if (!isObject(source) || !isObject(mapping)) return invalid("configure the source and mapping")
    const importId = identifier(parameters.import_id)
    if (operation === "apply" && !importId) return invalid("apply needs a stable import ID")
    if (operation === "apply" && preview_token !== undefined && (typeof preview_token !== "string" || !/^[a-f\d]{64}$/.test(preview_token))) {
      return invalid("use a preview token from an Inventory Sync preview")
    }
    const { snapshot, issues } = normalizeRows(await sourceRows(args), parameters)
    const rejected = (issues: string[]) => ({
      branch: "rejected",
      output: { status: "rejected", issues },
      logs: [`Rejected inventory sync with ${issues.length} issue(s)`],
    })
    if (issues.length) return rejected(issues)
    signal?.throwIfAborted()

    if (operation === "preview") {
      const plan = await planInventorySync(snapshot, container)
      if (plan.issues.length) return rejected(plan.issues)
      return {
        branch: "preview",
        output: { status: "preview", changes: plan.changes, preview_token: inventorySyncHash(plan.changes) },
        logs: [`Previewed ${plan.changes.length} inventory level(s)`],
      }
    }

    const transactionId = inventorySyncHash([automation.id, importId])
    const fingerprint = inventorySyncHash({ snapshot, preview_token })
    const lockOwner = randomUUID()
    const engine = container.resolve(Modules.WORKFLOW_ENGINE)
    const { result, transaction }: { result?: InventorySyncResult; transaction: { hasFinished(): boolean } } = await engine.run(
      INVENTORY_SYNC_WORKFLOW_ID,
      {
        transactionId,
        input: { snapshot, fingerprint, preview_token, lock_owner: lockOwner },
        throwOnError: true,
      }
    )
    if (!transaction.hasFinished() || !result) {
      throw new MedusaError(MedusaError.Types.CONFLICT, "inventory_sync: this import is still running")
    }
    if (result.fingerprint !== fingerprint) return rejected(["This import ID already belongs to a different snapshot or preview token."])
    if (result.issues.length) return rejected(result.issues)
    const changed = result.changes.filter(({ action }) => action !== "unchanged").length
    const replayed = result.lock_owner !== lockOwner
    return {
      branch: "applied",
      output: { status: "applied", import_id: importId, changes: result.changes, changed, replayed },
      logs: [replayed ? `Replayed import "${importId}"` : `Import "${importId}": ${changed} inventory level(s) changed`],
    }
  },
}
