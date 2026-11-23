import { MedusaError } from "@medusajs/framework/utils"
import { currentPrices, findPriceList, planPriceSync, priceKey, type PriceChange, type PriceRow, type PriceSyncSnapshot } from "../../price-sync/plan"
import { applySync, isPreviewToken, PRICE_MAPPING_KIND, PRICE_SOURCE_KIND, PRICE_VALIDATOR_KIND, syncHash, type SyncBatch } from "../../sync"
import { PRICE_SYNC_WORKFLOW_ID } from "../../types"
import "../../workflows/price-sync"
import type { AttachmentPort } from "../../types"
import type { NodeDefinition } from "../registry"
import { identifier, MAX_ROWS } from "./inventory-sync"
import { getPath, isObject } from "./list-helpers"

const invalid = (message: string): never => {
  throw new MedusaError(MedusaError.Types.INVALID_DATA, `price_sync: ${message}`)
}

type PriceSyncParameters = {
  operation?: "preview" | "apply"
  price_target?: "price_list" | "base_prices"
  price_list_id?: string
  price_list_title?: string
  price_list_status?: "draft" | "active"
  price_list_description?: string
  import_id?: string
  preview_token?: string
}

type PriceMappingParameters = {
  sku_field?: string
  amount_field?: string
  amount_unit?: "major" | "minor"
  currency_code?: string
  currency_field?: string
  currencies?: Record<string, string>
  min_quantity_field?: string
  max_quantity_field?: string
}

type Feed = { rows: unknown; format: "csv" | "erp" }
type MappedPrices = SyncBatch<PriceRow>

const attachmentPorts: AttachmentPort[] = [
  { id: "source", label: "Source", kind: PRICE_SOURCE_KIND, min: 1, max: 1 },
  { id: "mapping", label: "Mapping", kind: PRICE_MAPPING_KIND, min: 1, max: 1 },
  { id: "validators", label: "Validators", kind: PRICE_VALIDATOR_KIND, min: 0 },
]

/** Decimal places of a currency, such as 2 for USD and 0 for JPY; undefined for an unknown code. */
const precisionOf = (currency: string) => {
  try {
    return new Intl.NumberFormat("en", { style: "currency", currency: currency.toUpperCase() }).resolvedOptions().maximumFractionDigits
  } catch {
    return undefined
  }
}

const decimal = (value: unknown) => {
  const parsed = typeof value === "string" && /^\d+(\.\d+)?$/.test(value.trim()) ? Number(value) : value
  return typeof parsed === "number" && Number.isFinite(parsed) && parsed >= 0 ? parsed : undefined
}

const optionalCount = (value: unknown): number | null | undefined => {
  if (value === undefined || value === null || (typeof value === "string" && !value.trim())) return null
  const parsed = typeof value === "string" && /^\d+$/.test(value.trim()) ? Number(value) : value
  return typeof parsed === "number" && Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : undefined
}

export function normalizePriceRows(rows: unknown, format: "csv" | "erp", mapping: PriceMappingParameters): MappedPrices & { issues: string[] } {
  if (!Array.isArray(rows) || rows.length > MAX_ROWS) invalid(`the source must return a list of up to ${MAX_ROWS} price rows`)
  const fixedCurrency = identifier(mapping.currency_code).toLowerCase()
  const currencies = mapping.currencies
  if (fixedCurrency && isObject(currencies) && Object.keys(currencies).length) {
    invalid("set either one currency code or a currency map, not both")
  }
  if (currencies !== undefined && !isObject(currencies)) invalid("the currency map must be an object")
  const unit = mapping.amount_unit ?? "major"
  if (unit !== "major" && unit !== "minor") invalid("amount unit must be major or minor")
  const names = {
    sku: mapping.sku_field ?? "sku", amount: mapping.amount_field ?? "amount", currency: mapping.currency_field ?? "currency",
    min: mapping.min_quantity_field, max: mapping.max_quantity_field,
  }
  if ([names.sku, names.amount, names.currency].some((field) => !identifier(field))) invalid("mapping field names must be nonempty text")
  const read = (row: Record<string, unknown>, field: string) => format === "csv"
    ? Object.hasOwn(row, field) ? row[field] : undefined
    : getPath(row, field)

  const issues: string[] = []
  const byTarget = new Map<string, { row: PriceRow; row_number: number }>()
  for (const [index, record] of (rows as unknown[]).entries()) {
    const at = `Row ${index + 1}`
    if (!isObject(record)) {
      issues.push(`${at}: expected a price record`)
      continue
    }
    const sku = identifier(read(record, names.sku))
    const feedCurrency = identifier(read(record, names.currency))
    const currency = (fixedCurrency || (isObject(currencies) && Object.hasOwn(currencies, feedCurrency) ? identifier(currencies[feedCurrency]) : isObject(currencies) ? "" : feedCurrency)).toLowerCase()
    const precision = currency ? precisionOf(currency) : undefined
    const min = names.min ? optionalCount(read(record, names.min)) : null
    const max = names.max ? optionalCount(read(record, names.max)) : null
    const raw = decimal(read(record, names.amount))
    let amount: number | undefined
    if (raw !== undefined && precision !== undefined) {
      if (unit === "minor") amount = Number.isInteger(raw) ? Number((raw / 10 ** precision).toFixed(precision)) : undefined
      else amount = Number(raw.toFixed(precision)) === raw ? raw : undefined
    }
    if (!sku) issues.push(`${at}: missing or invalid SKU`)
    else if (!currency || precision === undefined) issues.push(`${at}: ${feedCurrency ? `currency "${feedCurrency}" is not a valid currency code` : "missing currency"}`)
    else if (amount === undefined) {
      issues.push(`${at}: amount must be a non-negative ${unit === "minor" ? "whole number of minor units" : `number with at most ${precision} decimal place(s)`} for ${currency.toUpperCase()}`)
    } else if (min === undefined || max === undefined || (min !== null && max !== null && min > max)) {
      issues.push(`${at}: minimum and maximum quantity must be whole numbers, with the minimum not above the maximum`)
    } else {
      const row: PriceRow = { sku, currency_code: currency, amount, min_quantity: min, max_quantity: max }
      const key = priceKey(row)
      if (byTarget.has(key)) issues.push(`${at}: duplicate price for SKU "${sku}" in ${currency.toUpperCase()} for this quantity range`)
      else byTarget.set(key, { row, row_number: index + 1 })
    }
  }
  const sorted = [...byTarget.keys()].sort().map((key) => byTarget.get(key)!)
  return { rows: sorted.map(({ row }) => row), row_numbers: sorted.map(({ row_number }) => row_number), issues }
}

export const priceSyncNode: NodeDefinition<PriceSyncParameters> = {
  type: "price_sync",
  label: "Price Sync",
  description: "Preview or apply a feed of prices to a price list, from CSV or an ERP JSON feed. Names the list by ID, or by title to create it on first apply.",
  outputs: ["preview", "applied", "rejected"],
  attachmentPorts,
  parameters: {
    type: "object",
    properties: {
      operation: { enum: ["preview", "apply"], default: "preview", "x-show-default": true },
      price_target: { enum: ["price_list", "base_prices"], default: "price_list", "x-show-default": true, title: "Write prices to", "x-enum-labels": { price_list: "A price list", base_prices: "Base prices" }, description: "Base prices are the variants' own prices, live on the storefront at once and not restorable by deleting a list. Prices are matched by currency and quantity range; a base price with price rules is left alone. Existing base prices are kept, never removed." },
      price_list_id: { type: "string", title: "Price list ID", description: "An existing price list to write prices into. Deleting or deactivating the list restores the previous prices. Set this or a title." },
      price_list_title: { type: "string", title: "Price list title", description: "Instead of an ID: the single price list with this title is used, and if there is none it is created on the first apply." },
      price_list_status: { enum: ["draft", "active"], default: "draft", "x-show-default": true, title: "New price list status", description: "For a list created from a title. Draft lists do not apply to the storefront until activated." },
      price_list_description: { type: "string", title: "New price list description", description: "For a list created from a title." },
      import_id: { "x-operations": ["apply"], "x-show-for-operations": ["apply"], title: "Import ID", type: "string", description: "Stable identifier for this feed snapshot. Reuse the ID when retrying." },
      preview_token: { "x-operations": ["apply"], title: "Preview token", type: "string", description: "Optional token from a preview. Rejects the apply if the preview has changed." },
    },
  },
  check: ({ operation, import_id, price_list_id, price_list_title, price_target }) => {
    const errors: string[] = []
    if (price_target === "base_prices") {
      if (price_list_id || price_list_title) errors.push("parameters: base prices take no price list")
    } else if (!price_list_id && !price_list_title) errors.push("parameters: set a price list ID or a price list title")
    if (price_list_id && price_list_title && price_target !== "base_prices") errors.push("parameters: set a price list ID or a price list title, not both")
    if (operation === "apply" && !import_id) errors.push("parameters.import_id: an import ID is required for apply")
    return errors
  },
  execute: async (args) => {
    const { parameters, container, automation, signal, runAttachments } = args
    const { operation = "preview", preview_token } = parameters
    if (operation !== "preview" && operation !== "apply") return invalid("choose Preview or Apply")
    const listId = identifier(parameters.price_list_id)
    const listTitle = identifier(parameters.price_list_title)
    const target = parameters.price_target ?? "price_list"
    if (target !== "price_list" && target !== "base_prices") return invalid("write prices to a price list or base prices")
    const base = target === "base_prices"
    if (base ? listId || listTitle : Boolean(listId) === Boolean(listTitle)) {
      return invalid(base ? "base prices take no price list" : "set a price list ID or a price list title, not both or neither")
    }
    const listStatus = parameters.price_list_status ?? "draft"
    if (listStatus !== "draft" && listStatus !== "active") return invalid("new price list status must be draft or active")
    const importId = identifier(parameters.import_id)
    if (operation === "apply" && !importId) return invalid("apply needs a stable import ID")
    if (operation === "apply" && preview_token !== undefined && !isPreviewToken(preview_token)) {
      return invalid("use a preview token from a Price Sync preview")
    }
    const rejected = (issues: string[]) => ({
      branch: "rejected",
      output: { status: "rejected", issues },
      logs: [`Rejected price sync with ${issues.length} issue(s)`],
    })
    if (!runAttachments) return invalid("attach a source and a mapping")
    const [feed] = await runAttachments("source", args.input)
    const [mappingResult] = await runAttachments("mapping", feed?.output)
    if (!mappingResult) return invalid("attach a source and a mapping")
    const mapped = mappingResult.output as MappedPrices & { issues: string[] }
    if (mapped.issues.length) return rejected(mapped.issues)

    // The snapshot stays {price_list_id, rows} when an ID is used, so retained imports still replay.
    const snapshot: PriceSyncSnapshot = {
      price_list_id: listId || null,
      ...(base ? { target: "base" as const } : {}),
      ...(listTitle ? { price_list: { title: listTitle, description: identifier(parameters.price_list_description) || "Created by Price Sync", status: listStatus } } : {}),
      rows: mapped.rows,
    }
    const list = await findPriceList(snapshot, container)
    if (list.issues.length) return rejected(list.issues)
    const batch: SyncBatch<PriceRow> = { rows: mapped.rows, row_numbers: mapped.row_numbers, context: { price_list_id: list.id } }
    const validations = await runAttachments("validators", batch)
    const policyIssues = validations.flatMap(({ node_name, output }) =>
      (output as { issues: string[] }).issues.map((issue) => `${node_name}: ${issue}`)
    )
    if (policyIssues.length) return rejected(policyIssues)
    signal?.throwIfAborted()

    if (operation === "preview") {
      const plan = await planPriceSync(snapshot, container)
      if (plan.issues.length) return rejected(plan.issues)
      return {
        branch: "preview",
        output: {
          status: "preview", price_list_id: plan.write.id,
          price_list: base ? "base_prices" : plan.write.id ? "existing" : "create", changes: plan.changes, preview_token: syncHash(plan.changes),
        },
        logs: [`Previewed ${plan.changes.length} price(s)${base || plan.write.id ? "" : ` for a new price list "${listTitle}"`}`],
      }
    }

    const outcome = await applySync<PriceSyncSnapshot, PriceChange>({
      container, workflowId: PRICE_SYNC_WORKFLOW_ID, automationId: automation.id,
      importId, snapshot, previewToken: preview_token, label: "price_sync",
    })
    if ("issues" in outcome) return rejected(outcome.issues)
    const { changes, changed, replayed } = outcome
    const applied = await findPriceList(snapshot, container)
    return {
      branch: "applied",
      output: { status: "applied", price_list_id: applied.id, import_id: importId, changes, changed, replayed },
      logs: [replayed ? `Replayed import "${importId}"` : `Import "${importId}": ${changed} price(s) changed`],
    }
  },
}

export const priceMapping: NodeDefinition<PriceMappingParameters> = {
  type: "price_mapping",
  label: "Price Mapping",
  description: "Maps feed columns to SKU, currency, amount and an optional quantity range.",
  attachmentKind: PRICE_MAPPING_KIND,
  parameters: {
    type: "object",
    properties: {
      sku_field: { type: "string", default: "sku", "x-show-default": true, title: "SKU field" },
      amount_field: { type: "string", default: "amount", "x-show-default": true, title: "Amount field" },
      amount_unit: { enum: ["major", "minor"], default: "major", "x-show-default": true, title: "Amount unit", "x-enum-labels": { major: "Major units (19.99)", minor: "Minor units (1999)" } },
      currency_code: { type: "string", title: "Currency code", description: "One currency for every row, such as usd. Leave blank to read it from the feed." },
      currency_field: { type: "string", default: "currency", title: "Currency field" },
      currencies: { type: "object", title: "Currency map", description: "Optional. Maps feed codes to Medusa currency codes.", additionalProperties: { type: "string" } },
      min_quantity_field: { type: "string", title: "Minimum quantity field", description: "Optional, for quantity tiers." },
      max_quantity_field: { type: "string", title: "Maximum quantity field", description: "Optional, for quantity tiers." },
    },
  },
  check: (parameters) => {
    const mapped = isObject(parameters.currencies) && Object.keys(parameters.currencies).length > 0
    return parameters.currency_code && mapped ? ["parameters: set either one currency code or a currency map, not both"] : []
  },
  execute: ({ input, parameters }) => {
    if (!isObject(input) || (input.format !== "csv" && input.format !== "erp")) return invalid("mapping needs the output of a price feed")
    const output = normalizePriceRows((input as Feed).rows, input.format, parameters)
    return { output, branch: output.issues.length ? "rejected" : "mapped" }
  },
}

const priceBatch = (input: unknown, name: string) => {
  if (!isObject(input) || !Array.isArray(input.rows) || !Array.isArray(input.row_numbers)) {
    return invalid(`${name} needs a mapped price batch`)
  }
  return input as unknown as SyncBatch<PriceRow>
}

const money = (value: unknown, label: string) =>
  value === undefined ? undefined : decimal(value) ?? invalid(`${label} must be a non-negative number`)

const describe = ({ sku, currency_code }: PriceRow) => `SKU "${sku}", ${currency_code.toUpperCase()}`

export const priceDeltaLimit: NodeDefinition<{ max_change_percent: number; ignore_change_up_to?: number }> = {
  type: "price_delta_limit",
  label: "Price Delta Limit",
  description: "Rejects a batch that moves a price by more than a percentage, such as a feed with a misplaced decimal.",
  attachmentKind: PRICE_VALIDATOR_KIND,
  parameters: {
    type: "object",
    required: ["max_change_percent"],
    properties: {
      max_change_percent: { type: "number", title: "Maximum change (%)", description: "Compared with the price in the list, or the variant's base price when the list has none. Prices with neither are not checked." },
      ignore_change_up_to: { type: "number", default: 0, title: "Ignore changes of up to (amount)", description: "Small changes, in the major unit such as 0.50, always pass." },
    },
  },
  execute: async ({ input, parameters, container }) => {
    const percent = money(parameters.max_change_percent, "maximum change") ?? invalid("maximum change must be a non-negative percentage")
    const tolerance = money(parameters.ignore_change_up_to, "ignored change") ?? 0
    const { rows, row_numbers, context } = priceBatch(input, "price delta limit")
    if (!context || !("price_list_id" in context)) return invalid("price delta limit must be attached to Price Sync")
    // A price list that does not exist yet has no prices, so rows are compared with base prices.
    const priceListId = identifier(context.price_list_id) || null
    const current = await currentPrices(rows, priceListId, container)
    const issues = rows.flatMap((row, index) => {
      const { list, base } = current.get(priceKey(row)) ?? {}
      const previous = list ?? base
      if (!previous) return []
      const change = Math.abs(row.amount - previous)
      const changePercent = (change / previous) * 100
      return change > tolerance && changePercent > percent
        ? [`Row ${row_numbers[index]} (${describe(row)}): ${previous} to ${row.amount} changes the price by ${Math.round(changePercent * 10) / 10}%, over the ${percent}% limit (against the ${list !== undefined ? "price list" : "base"} price)`]
        : []
    })
    return { output: { issues }, branch: issues.length ? "rejected" : "passed" }
  },
}

export const priceBounds: NodeDefinition<{ minimum?: number; maximum?: number }> = {
  type: "price_bounds",
  label: "Price Floor / Ceiling",
  description: "Rejects prices below a floor or above a ceiling, such as 0 or an extra digit.",
  attachmentKind: PRICE_VALIDATOR_KIND,
  parameters: {
    type: "object",
    properties: {
      minimum: { type: "number", title: "Minimum price", description: "In the major unit, such as 0.01." },
      maximum: { type: "number", title: "Maximum price" },
    },
  },
  check: ({ minimum, maximum }) => minimum === undefined && maximum === undefined ? ["parameters: set a minimum price, a maximum price, or both"] : [],
  execute: ({ input, parameters }) => {
    const minimum = money(parameters.minimum, "minimum price")
    const maximum = money(parameters.maximum, "maximum price")
    if (minimum === undefined && maximum === undefined) return invalid("set a minimum price, a maximum price, or both")
    if (minimum !== undefined && maximum !== undefined && maximum < minimum) return invalid("maximum price cannot be below minimum price")
    const { rows, row_numbers } = priceBatch(input, "price bounds")
    const issues = rows.flatMap((row, index) => minimum !== undefined && row.amount < minimum
      ? [`Row ${row_numbers[index]} (${describe(row)}): ${row.amount} is below the minimum ${minimum}`]
      : maximum !== undefined && row.amount > maximum
        ? [`Row ${row_numbers[index]} (${describe(row)}): ${row.amount} is above the maximum ${maximum}`]
        : []
    )
    return { output: { issues }, branch: issues.length ? "rejected" : "passed" }
  },
}
