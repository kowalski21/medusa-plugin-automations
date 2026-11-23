import { MedusaError } from "@medusajs/framework/utils"
import type { JsonSchema } from "../../discovery/schema"
import { readCatalog, type CatalogRow } from "../../export/catalog"
import type { AttachmentPort } from "../../types"
import type { NodeDefinition } from "../registry"
import { formatCsv } from "./csv"
import { fileUploadNode } from "./file-upload"
import { httpRequestNode } from "./http-request"
import { isObject } from "./list-helpers"
import { s3UploadNode } from "./s3-upload"

const invalid = (message: string): never => {
  throw new MedusaError(MedusaError.Types.INVALID_DATA, `catalog_export: ${message}`)
}

/** Port kinds for exports. They are not specific to the catalog, so other exports can reuse the formats and destinations. */
export const EXPORT_FORMAT_KIND = "export-format"
export const EXPORT_DESTINATION_KIND = "export-destination"

export const DEFAULT_MAX_ROWS = 10_000
export const MAX_ROWS_LIMIT = 50_000
const MAX_BYTES = 10 * 1024 * 1024
const STATUSES = ["any", "draft", "proposed", "published", "rejected"]

type CatalogExportParameters = {
  status?: string
  price_currencies?: string
  max_rows?: number
  filename?: string
}

/** What a format sub-node receives, and what it returns for the destinations. */
type FormatInput = { columns: string[]; rows: CatalogRow[] }
type FormatOutput = { content: string; mime_type: string; extension: string }
/** What a destination sub-node receives. */
type DestinationInput = { filename: string; content: string; mime_type: string; rows: number }

export const exportPorts: AttachmentPort[] = [
  { id: "format", label: "Format", kind: EXPORT_FORMAT_KIND, min: 1, max: 1 },
  { id: "destinations", label: "Destinations", kind: EXPORT_DESTINATION_KIND, min: 1 },
]

const currenciesOf = (value: unknown) => {
  if (value === undefined || value === null || value === "") return []
  if (typeof value !== "string") return invalid("price currencies must be text such as usd, eur")
  const codes = [...new Set(value.split(",").map((code) => code.trim().toLowerCase()).filter(Boolean))]
  if (codes.length > 10 || codes.some((code) => !/^[a-z]{3}$/.test(code))) {
    return invalid("price currencies must be up to 10 three-letter codes such as usd, eur")
  }
  return codes
}

export const catalogExportNode: NodeDefinition<CatalogExportParameters> = {
  type: "catalog_export",
  label: "Catalog Export",
  description: "Writes the catalog, one row per variant, to a file in CSV or JSON and sends it to one or more destinations.",
  outputs: ["exported", "rejected"],
  attachmentPorts: exportPorts,
  parameters: {
    type: "object",
    properties: {
      status: { enum: STATUSES, default: "any", "x-show-default": true, title: "Product status", description: "Export only products with this status." },
      price_currencies: { type: "string", title: "Price currencies", description: "Optional, such as usd, eur. Adds a price_<code> column with each variant's base price in that currency." },
      max_rows: { type: "integer", default: DEFAULT_MAX_ROWS, title: "Maximum rows", description: `The export is rejected, not cut short, if the catalog has more variants than this. Up to ${MAX_ROWS_LIMIT}.` },
      filename: { type: "string", title: "File name", description: "Without the extension, which the format adds. Defaults to catalog-export and the time." },
    },
  },
  check: ({ max_rows, filename }) => {
    const errors: string[] = []
    if (typeof max_rows === "number" && (!Number.isInteger(max_rows) || max_rows < 1 || max_rows > MAX_ROWS_LIMIT)) {
      errors.push(`parameters.max_rows: use a whole number from 1 to ${MAX_ROWS_LIMIT}`)
    }
    if (typeof filename === "string" && /[\\/\0]/.test(filename)) errors.push("parameters.filename: must not contain slashes")
    return errors
  },
  execute: async ({ parameters, container, signal, runAttachments }) => {
    const status = parameters.status ?? "any"
    if (!STATUSES.includes(status)) return invalid(`status must be one of ${STATUSES.join(", ")}`)
    const maxRows = parameters.max_rows === undefined ? DEFAULT_MAX_ROWS : parameters.max_rows
    if (!Number.isInteger(maxRows) || maxRows < 1 || maxRows > MAX_ROWS_LIMIT) return invalid(`maximum rows must be a whole number from 1 to ${MAX_ROWS_LIMIT}`)
    const currencies = currenciesOf(parameters.price_currencies)
    const base = (parameters.filename ?? "").trim()
    if (/[\\/\0]/.test(base)) return invalid("file name must not contain slashes")
    if (!runAttachments) return invalid("attach a format and a destination")
    const rejected = (issues: string[]) => ({
      branch: "rejected", output: { status: "rejected", issues }, logs: [`Rejected catalog export: ${issues[0]}`],
    })

    const catalog = await readCatalog(container, { status: status === "any" ? "" : status, currencies, maxRows })
    if ("tooMany" in catalog) return rejected([`The catalog has more than ${maxRows} variants. Raise the maximum rows, up to ${MAX_ROWS_LIMIT}, or export one status at a time`])
    signal?.throwIfAborted()

    return sendExport(runAttachments, { base, defaultName: "catalog-export", columns: catalog.columns, rows: catalog.rows, label: `${catalog.rows.length} variant(s) of ${catalog.products} product(s)`, counts: { products: catalog.products } })
  },
}

/** What a root hands the formats and destinations. Shared by every export root. */
export async function sendExport(
  runAttachments: (port: string, input: unknown) => Promise<{ node_name: string; output: unknown }[]>,
  { base, defaultName, columns, rows, label, counts }: { base: string; defaultName: string; columns: string[]; rows: CatalogRow[]; label: string; counts: Record<string, number> }
) {
  const rejected = (issues: string[]) => ({
    branch: "rejected", output: { status: "rejected", issues }, logs: [`Rejected export: ${issues[0]}`],
  })
  const [formatted] = await runAttachments("format", { columns, rows } satisfies FormatInput)
  if (!formatted) return invalid("attach a format")
  const { content, mime_type, extension } = formatted.output as FormatOutput
  const bytes = Buffer.byteLength(content, "utf8")
  if (bytes > MAX_BYTES) return rejected([`The export is ${Math.round(bytes / 1024 / 1024)} MB, over the ${MAX_BYTES / 1024 / 1024} MB limit. Export fewer rows`])

  const filename = `${base || `${defaultName}-${new Date().toISOString().replace(/[:.]/g, "-")}`}.${extension}`
  const destinations = await runAttachments("destinations", { filename, content, mime_type, rows: rows.length } satisfies DestinationInput)
  return {
    branch: "exported",
    output: { status: "exported", filename, format: extension, ...counts, rows: rows.length, bytes, destinations: destinations.map(({ node_name, output }) => ({ node_name, output })) },
    logs: [`Exported ${label} to ${destinations.length} destination(s)`],
  }
}

const formatInput = (input: unknown, name: string) => {
  if (!isObject(input) || !Array.isArray(input.columns) || !Array.isArray(input.rows)) return invalid(`${name} needs the rows of an export`)
  return input as unknown as FormatInput
}

export const catalogCsvFormat: NodeDefinition<{ delimiter?: string; header?: boolean; neutralize_formulas?: boolean }> = {
  type: "catalog_csv_format",
  label: "CSV Format",
  description: "Writes the rows as CSV text.",
  attachmentKind: EXPORT_FORMAT_KIND,
  parameters: {
    type: "object",
    properties: {
      delimiter: { type: "string", default: ",", "x-show-default": true, title: "Delimiter", description: "One character between fields." },
      header: { type: "boolean", default: true, title: "Header row" },
      neutralize_formulas: { type: "boolean", default: true, title: "Protect against spreadsheet formulas", description: "Starts a text cell that begins with =, +, - or @ with an apostrophe, so a spreadsheet does not run it. Turn off for a machine reader that needs the exact text." },
    },
  },
  check: ({ delimiter }) =>
    typeof delimiter === "string" && !delimiter.startsWith("=") && (delimiter.length !== 1 || /["\r\n]/.test(delimiter))
      ? ["parameters.delimiter: use a single character other than a quote or a line break"] : [],
  execute: ({ input, parameters }) => {
    const { columns, rows } = formatInput(input, "CSV format")
    const delimiter = parameters.delimiter ?? ","
    if (delimiter.length !== 1 || /["\r\n]/.test(delimiter)) return invalid("delimiter must be a single character other than a quote or a line break")
    const content = formatCsv(columns, rows, { delimiter, header: parameters.header !== false, neutralizeFormulas: parameters.neutralize_formulas !== false })
    return { output: { content, mime_type: "text/csv", extension: "csv" } satisfies FormatOutput }
  },
}

export const catalogJsonFormat: NodeDefinition<{ pretty?: boolean }> = {
  type: "catalog_json_format",
  label: "JSON Format",
  description: "Writes the rows as a JSON array of objects.",
  attachmentKind: EXPORT_FORMAT_KIND,
  parameters: { type: "object", properties: { pretty: { type: "boolean", default: false, title: "Indent the JSON" } } },
  execute: ({ input, parameters }) => {
    const { rows } = formatInput(input, "JSON format")
    return { output: { content: JSON.stringify(rows, null, parameters.pretty ? 2 : 0), mime_type: "application/json", extension: "json" } satisfies FormatOutput }
  },
}

const destinationInput = (input: unknown, name: string) => {
  if (!isObject(input) || typeof input.content !== "string" || typeof input.filename !== "string") return invalid(`${name} needs the content of an export`)
  return input as unknown as DestinationInput
}

export const catalogFileDestination: NodeDefinition<{ filename?: string; access?: "public" | "private" }> = {
  type: "catalog_file_destination",
  label: "File Module Destination",
  description: "Stores the export through Medusa's configured File Module provider.",
  attachmentKind: EXPORT_DESTINATION_KIND,
  parameters: {
    type: "object",
    properties: {
      filename: { type: "string", title: "File name", description: "Defaults to the export's file name." },
      access: { enum: ["private", "public"], default: "private", "x-show-default": true, title: "Access", description: "A public file can be read by anyone with its URL. A catalog export is usually private." },
    },
  },
  execute: (args) => {
    const { content, filename, mime_type } = destinationInput(args.input, "File destination")
    return fileUploadNode.execute({
      ...args,
      parameters: { content, filename: args.parameters.filename?.trim() || filename, mime_type, access: args.parameters.access ?? "private" },
    })
  },
}

export const catalogS3Destination: NodeDefinition<{ credential?: string; bucket?: string; key?: string }> = {
  type: "catalog_s3_destination",
  label: "S3 Destination",
  description: "Uploads the export to an S3 bucket.",
  attachmentKind: EXPORT_DESTINATION_KIND,
  parameters: {
    type: "object",
    required: ["credential", "bucket"],
    properties: {
      credential: (s3UploadNode.parameters!.properties as Record<string, JsonSchema>).credential,
      bucket: { type: "string", title: "Bucket" },
      key: { type: "string", title: "Object key", description: "Defaults to the export's file name. End it with a slash to use it as a folder, such as exports/." },
    },
  },
  check: ({ credential, bucket }) => [
    ...(typeof credential === "string" && credential.trim() ? [] : ["parameters.credential is required"]),
    ...(typeof bucket === "string" && bucket.trim() ? [] : ["parameters.bucket is required"]),
  ],
  execute: (args) => {
    const { content, filename, mime_type } = destinationInput(args.input, "S3 destination")
    const key = args.parameters.key?.trim()
    return s3UploadNode.execute({
      ...args,
      parameters: {
        operation: "upload", credential: args.parameters.credential, bucket: args.parameters.bucket, content,
        key: !key ? filename : key.endsWith("/") ? `${key}${filename}` : key, content_type: mime_type,
      },
    })
  },
}

export const catalogHttpDestination: NodeDefinition<{ url?: string; method?: string; credential?: string; headers?: Record<string, string> }> = {
  type: "catalog_http_destination",
  label: "HTTP Destination",
  description: "Sends the export as the body of an HTTP PUT or POST.",
  attachmentKind: EXPORT_DESTINATION_KIND,
  parameters: {
    type: "object",
    required: ["url"],
    properties: {
      url: { type: "string", title: "URL" },
      method: { enum: ["PUT", "POST"], default: "PUT", "x-show-default": true, title: "Method" },
      credential: (httpRequestNode.parameters!.properties as Record<string, JsonSchema>).credential,
      headers: { type: "object", title: "Headers", additionalProperties: { type: "string" }, description: "Content-Type is set from the format unless you set it here." },
    },
  },
  check: ({ url, method }) => [
    ...(typeof url === "string" && url.trim() ? [] : ["parameters.url is required"]),
    ...(method === undefined || method === "PUT" || method === "POST" || (typeof method === "string" && method.startsWith("=")) ? [] : ["parameters.method must be PUT or POST"]),
  ],
  execute: (args) => {
    const { content, mime_type } = destinationInput(args.input, "HTTP destination")
    const { url, method = "PUT", credential, headers } = args.parameters
    return httpRequestNode.execute({
      ...args,
      parameters: { url, method, credential, body: content, headers: { "Content-Type": mime_type, ...headers }, fail_on_error_status: true },
    })
  },
}
