import { MedusaError } from "@medusajs/framework/utils"
import { groupProducts, planProductImport, productIssues, type ProductChange, type ProductImportSnapshot, type ProductRow } from "../../product-import/plan"
import { applySync, isPreviewToken, PRODUCT_MAPPING_KIND, PRODUCT_SOURCE_KIND, PRODUCT_VALIDATOR_KIND, syncHash, type SyncBatch } from "../../sync"
import { PRODUCT_IMPORT_WORKFLOW_ID } from "../../types"
import "../../workflows/product-import"
import type { AttachmentPort } from "../../types"
import type { NodeDefinition } from "../registry"
import { identifier, MAX_ROWS } from "./inventory-sync"
import { getPath, isObject } from "./list-helpers"

const invalid = (message: string): never => {
  throw new MedusaError(MedusaError.Types.INVALID_DATA, `product_import: ${message}`)
}

const MAX_DESCRIPTION_LENGTH = 10_000
const HANDLE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

type ProductImportParameters = {
  operation?: "preview" | "apply"
  import_id?: string
  preview_token?: string
  status?: "draft" | "published"
  if_exists?: "reject" | "skip" | "update"
  shipping_profile_id?: string
  sales_channel_id?: string
}

type ProductMappingParameters = {
  handle_field?: string
  title_field?: string
  description_field?: string
  sku_field?: string
  variant_title_field?: string
  /** Option name to the feed column holding its value. Leave empty for products without options. */
  options?: Record<string, string>
  /** What a blank option value means: `reject` (default) is a mistake, `skip` says the product has no such option. */
  blank_option_values?: "reject" | "skip"
}

type Feed = { rows: unknown; format: "csv" | "erp" }
type MappedProducts = SyncBatch<ProductRow> & { issues: string[] }

const attachmentPorts: AttachmentPort[] = [
  { id: "source", label: "Source", kind: PRODUCT_SOURCE_KIND, min: 1, max: 1 },
  { id: "mapping", label: "Mapping", kind: PRODUCT_MAPPING_KIND, min: 1, max: 1 },
  { id: "validators", label: "Validators", kind: PRODUCT_VALIDATOR_KIND, min: 0 },
]

export function normalizeProductRows(rows: unknown, format: "csv" | "erp", mapping: ProductMappingParameters): MappedProducts {
  if (!Array.isArray(rows) || rows.length > MAX_ROWS) invalid(`the source must return a list of up to ${MAX_ROWS} variant rows`)
  const options = mapping.options ?? {}
  if (!isObject(options) || Object.values(options).some((column) => !identifier(column))) {
    invalid("options must map each option name to a feed column")
  }
  const blanks = mapping.blank_option_values ?? "reject"
  if (blanks !== "reject" && blanks !== "skip") invalid("blank option values must be reject or skip")
  const names = {
    handle: mapping.handle_field ?? "handle", title: mapping.title_field ?? "title", sku: mapping.sku_field ?? "sku",
    description: mapping.description_field, variantTitle: mapping.variant_title_field,
  }
  if ([names.handle, names.title, names.sku].some((field) => !identifier(field))) invalid("mapping field names must be nonempty text")
  const read = (row: Record<string, unknown>, field: string) => format === "csv"
    ? Object.hasOwn(row, field) ? row[field] : undefined
    : getPath(row, field)

  const issues: string[] = []
  const parsed: { row: ProductRow; row_number: number }[] = []
  const seenSkus = new Map<string, number>()
  for (const [index, record] of (rows as unknown[]).entries()) {
    const at = `Row ${index + 1}`
    if (!isObject(record)) {
      issues.push(`${at}: expected a product record`)
      continue
    }
    const handle = identifier(read(record, names.handle))
    const title = identifier(read(record, names.title))
    const sku = identifier(read(record, names.sku))
    const rawDescription = names.description ? read(record, names.description) : undefined
    const description = typeof rawDescription === "string" && rawDescription.trim() ? rawDescription.trim() : null
    const read_ = Object.entries(options).map(([name, column]) => [name, identifier(read(record, column))] as const)
    // With "skip", a blank value means this product has no such option, as in an export of mixed products.
    const optionValues = Object.fromEntries(blanks === "skip" ? read_.filter(([, value]) => value) : read_)
    const missing = Object.entries(optionValues).filter(([, value]) => !value).map(([name]) => name)
    if (!HANDLE.test(handle)) issues.push(`${at}: handle must be lowercase letters and numbers separated by hyphens, such as "blue-shirt"`)
    else if (!title) issues.push(`${at}: missing title`)
    else if (!sku) issues.push(`${at}: missing SKU`)
    else if (missing.length) issues.push(`${at}: missing value for option ${missing.map((name) => `"${name}"`).join(", ")}`)
    else if (description && description.length > MAX_DESCRIPTION_LENGTH) issues.push(`${at}: description is longer than ${MAX_DESCRIPTION_LENGTH} characters`)
    else if (seenSkus.has(sku)) issues.push(`${at}: duplicate SKU "${sku}" (also row ${seenSkus.get(sku)})`)
    else {
      seenSkus.set(sku, index + 1)
      const values = Object.keys(optionValues).length ? optionValues : { Default: "Default" }
      const variantTitle = (names.variantTitle && identifier(read(record, names.variantTitle)))
        || (Object.keys(optionValues).length ? Object.values(optionValues).join(" / ") : sku)
      parsed.push({ row: { handle, title, description, sku, variant_title: variantTitle, options: values }, row_number: index + 1 })
    }
  }
  if (!issues.length) {
    for (const [handle, variants] of groupProducts(parsed.map(({ row }) => row))) {
      issues.push(...productIssues(handle, variants, variants.map(({ sku }) => seenSkus.get(sku)!)))
    }
  }
  return { rows: parsed.map(({ row }) => row), row_numbers: parsed.map(({ row_number }) => row_number), issues }
}

export const productImportNode: NodeDefinition<ProductImportParameters> = {
  type: "product_import",
  label: "Product Import",
  description: "Preview or apply a feed of products and variants, from CSV or an ERP JSON feed. Creates new products and, if you choose, updates existing ones by handle.",
  outputs: ["preview", "applied", "rejected"],
  attachmentPorts,
  parameters: {
    type: "object",
    properties: {
      operation: { enum: ["preview", "apply"], default: "preview", "x-show-default": true },
      status: { enum: ["draft", "published"], default: "draft", "x-show-default": true, title: "New product status", description: "Draft products stay off the storefront until published." },
      if_exists: { enum: ["reject", "skip", "update"], default: "reject", "x-show-default": true, title: "When a product already exists", "x-enum-labels": { reject: "Reject the import", skip: "Skip that product", update: "Update it" }, description: "Update changes a product's title and, when the feed has one, its description, renames existing variants and adds variants with new SKUs. It never removes variants, changes option values, status, prices or stock." },
      shipping_profile_id: { type: "string", title: "Shipping profile ID", description: "Optional. Linked to each new product." },
      sales_channel_id: { type: "string", title: "Sales channel ID", description: "Optional. Each new product is added to this channel." },
      import_id: { "x-operations": ["apply"], "x-show-for-operations": ["apply"], title: "Import ID", type: "string", description: "Stable identifier for this feed snapshot. Reuse the ID when retrying." },
      preview_token: { "x-operations": ["apply"], title: "Preview token", type: "string", description: "Optional token from a preview. Rejects the apply if the preview has changed." },
    },
  },
  check: ({ operation, import_id }) => operation === "apply" && !import_id ? ["parameters.import_id: an import ID is required for apply"] : [],
  execute: async (args) => {
    const { parameters, container, automation, signal, runAttachments } = args
    const { operation = "preview", preview_token, status = "draft", if_exists = "reject" } = parameters
    if (operation !== "preview" && operation !== "apply") return invalid("choose Preview or Apply")
    if (status !== "draft" && status !== "published") return invalid("new product status must be draft or published")
    if (if_exists !== "reject" && if_exists !== "skip" && if_exists !== "update") return invalid("choose what to do when a product already exists")
    const importId = identifier(parameters.import_id)
    if (operation === "apply" && !importId) return invalid("apply needs a stable import ID")
    if (operation === "apply" && preview_token !== undefined && !isPreviewToken(preview_token)) {
      return invalid("use a preview token from a Product Import preview")
    }
    const rejected = (issues: string[]) => ({
      branch: "rejected",
      output: { status: "rejected", issues },
      logs: [`Rejected product import with ${issues.length} issue(s)`],
    })
    if (!runAttachments) return invalid("attach a source and a mapping")
    const [feed] = await runAttachments("source", args.input)
    const [mappingResult] = await runAttachments("mapping", feed?.output)
    if (!mappingResult) return invalid("attach a source and a mapping")
    const mapped = mappingResult.output as MappedProducts
    if (mapped.issues.length) return rejected(mapped.issues)

    const validations = await runAttachments("validators", { rows: mapped.rows, row_numbers: mapped.row_numbers } satisfies SyncBatch<ProductRow>)
    const policyIssues = validations.flatMap(({ node_name, output }) =>
      (output as { issues: string[] }).issues.map((issue) => `${node_name}: ${issue}`)
    )
    if (policyIssues.length) return rejected(policyIssues)
    signal?.throwIfAborted()

    const snapshot: ProductImportSnapshot = {
      rows: mapped.rows, status, if_exists,
      shipping_profile_id: identifier(parameters.shipping_profile_id) || null,
      sales_channel_id: identifier(parameters.sales_channel_id) || null,
    }
    if (operation === "preview") {
      const plan = await planProductImport(snapshot, container)
      if (plan.issues.length) return rejected(plan.issues)
      return {
        branch: "preview",
        output: { status: "preview", changes: plan.changes, preview_token: syncHash(plan.changes) },
        logs: [`Previewed ${plan.changes.length} product(s)`],
      }
    }

    const outcome = await applySync<ProductImportSnapshot, ProductChange>({
      container, workflowId: PRODUCT_IMPORT_WORKFLOW_ID, automationId: automation.id,
      importId, snapshot, previewToken: preview_token, label: "product_import",
    })
    if ("issues" in outcome) return rejected(outcome.issues)
    const { changes, changed, replayed } = outcome
    return {
      branch: "applied",
      output: { status: "applied", import_id: importId, changes, changed, replayed },
      logs: [replayed ? `Replayed import "${importId}"` : `Import "${importId}": ${changed} product(s) changed`],
    }
  },
}

export const productMapping: NodeDefinition<ProductMappingParameters> = {
  type: "product_mapping",
  label: "Product Mapping",
  description: "Maps feed columns to a product's handle, title and description, and to each variant's SKU and options. One row is one variant.",
  attachmentKind: PRODUCT_MAPPING_KIND,
  parameters: {
    type: "object",
    properties: {
      handle_field: { type: "string", default: "handle", "x-show-default": true, title: "Handle field", description: "Rows with the same handle become the variants of one product." },
      title_field: { type: "string", default: "title", "x-show-default": true, title: "Title field" },
      sku_field: { type: "string", default: "sku", "x-show-default": true, title: "SKU field" },
      description_field: { type: "string", title: "Description field" },
      variant_title_field: { type: "string", title: "Variant title field", description: "Optional. Defaults to the option values, or the SKU for a product without options." },
      options: { type: "object", title: "Options", description: "Option name to feed column, such as Size to size. Leave empty for products without options.", additionalProperties: { type: "string" } },
      blank_option_values: { enum: ["reject", "skip"], default: "reject", "x-show-default": true, title: "Blank option value", "x-enum-labels": { reject: "Reject the row", skip: "The product has no such option" }, description: "Use the second for a feed that lists products with different options in shared columns, such as a Catalog Export." },
    },
  },
  execute: ({ input, parameters }) => {
    if (!isObject(input) || (input.format !== "csv" && input.format !== "erp")) return invalid("mapping needs the output of a product feed")
    const output = normalizeProductRows((input as Feed).rows, input.format, parameters)
    return { output, branch: output.issues.length ? "rejected" : "mapped" }
  },
}

export const productSkuPattern: NodeDefinition<{ pattern: string }> = {
  type: "product_sku_pattern",
  label: "SKU Pattern",
  description: "Rejects SKUs that do not match a pattern, such as ^[A-Z0-9-]+$.",
  attachmentKind: PRODUCT_VALIDATOR_KIND,
  parameters: {
    type: "object",
    required: ["pattern"],
    properties: { pattern: { type: "string", title: "Pattern", description: "A regular expression the whole SKU must match." } },
  },
  check: ({ pattern }) => {
    if (typeof pattern !== "string" || !pattern) return ["parameters.pattern: a pattern is required"]
    try {
      new RegExp(pattern)
      return []
    } catch {
      return ["parameters.pattern: not a valid regular expression"]
    }
  },
  execute: ({ input, parameters }) => {
    const { pattern } = parameters
    if (typeof pattern !== "string" || !pattern) return invalid("SKU pattern needs a pattern")
    let expression: RegExp
    try {
      expression = new RegExp(`^(?:${pattern})$`)
    } catch {
      return invalid("SKU pattern is not a valid regular expression")
    }
    if (!isObject(input) || !Array.isArray(input.rows) || !Array.isArray(input.row_numbers)) return invalid("SKU pattern needs a mapped product batch")
    const { rows, row_numbers } = input as unknown as SyncBatch<ProductRow>
    const issues = rows.flatMap(({ sku }, index) => expression.test(sku) ? [] : [`Row ${row_numbers[index]}: SKU "${sku}" does not match ${pattern}`])
    return { output: { issues }, branch: issues.length ? "rejected" : "passed" }
  },
}
