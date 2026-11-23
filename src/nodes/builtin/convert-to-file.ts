import { MedusaError } from "@medusajs/framework/utils"
import type { NodeDefinition } from "../registry"
import { storeUpload, MAX_UPLOAD_BYTES } from "../../uploads"
import { formatCsv } from "./csv"
import { MAX_ITEMS, isObject, listFrom } from "./list-helpers"
import { writeXlsx, type XlsxCell } from "./xlsx-writer"

const FORMATS = ["csv", "xlsx", "json", "text"] as const
type Format = (typeof FORMATS)[number]
const MAX_CELLS = 250_000
const MAX_INLINE_CHARS = 1_000_000

const TYPES: Record<Format, { mime: string; extension: string }> = {
  csv: { mime: "text/csv", extension: "csv" },
  xlsx: { mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", extension: "xlsx" },
  json: { mime: "application/json", extension: "json" },
  text: { mime: "text/plain", extension: "txt" },
}

type Parameters = {
  format?: Format
  items?: unknown
  text?: unknown
  columns?: string[]
  filename?: string
  delimiter?: string
  header?: boolean
  neutralize_formulas?: boolean
  sheet_name?: string
  pretty?: boolean
  store?: boolean
  access?: "private" | "public"
}

const fail = (message: string): never => {
  throw new MedusaError(MedusaError.Types.INVALID_DATA, `convert_to_file: ${message}`)
}

const flat = (value: unknown): string | number | boolean | null =>
  value === null || value === undefined ? null : typeof value === "object" ? JSON.stringify(value) : (value as string | number | boolean)

/** The rows as a grid: the columns given (or every key seen, in the order first seen) and each row's values under them. */
function gridOf(items: unknown[], columns: string[] | undefined, header: boolean): { columns: string[]; grid: XlsxCell[][] } {
  const listRows = items.every(Array.isArray)
  if (listRows && !columns) {
    const grid = (items as unknown[][]).map((row) => row.map(flat))
    return { columns: [], grid }
  }
  const names = columns?.length ? columns : [...new Set(items.flatMap((item) => (isObject(item) ? Object.keys(item) : [])))]
  if (!names.length) fail("there are no columns: the items have no fields, so name the columns")
  const grid = items.map((item) => names.map((name, index) => flat(Array.isArray(item) ? item[index] : isObject(item) ? item[name] : item)))
  return { columns: names, grid: header ? [names, ...grid] : grid }
}

export const convertToFileNode: NodeDefinition<Parameters> = {
  type: "convert_to_file",
  label: "Convert to File",
  description: "Turns data into a file: a list of items into CSV or Excel, any data into JSON, or text into a text file. The file is kept in the File Module, so a later node can use it by its id.",
  parameters: {
    type: "object",
    required: ["format"],
    properties: {
      format: { type: "string", enum: [...FORMATS], default: "csv", "x-show-default": true, title: "Format" },
      items: { description: "csv, xlsx: the list of items (objects, or lists), such as ={{ $json.orders }}. json: the data to write. Empty uses the data that reached this node." },
      text: { type: "string", "x-formats": ["text"], description: "text: the content of the file." },
      columns: { type: "array", items: { type: "string" }, title: "Columns", description: "csv, xlsx: the fields to write, in this order. Empty writes every field of the items, in the order they have, which is not always the order you saw: data that was stored in the database comes back with its fields shortest name first. Name the columns when the order matters." },
      filename: { type: "string", title: "File name", description: "Without the extension, which follows the format. Defaults to export." },
      delimiter: { type: "string", default: ",", title: "CSV delimiter", description: "csv: one character between fields." },
      header: { type: "boolean", default: true, "x-show-default": true, title: "Header row", description: "csv, xlsx: a first row with the column names." },
      neutralize_formulas: { type: "boolean", default: true, title: "Protect against spreadsheet formulas", description: "csv: a text that starts with = + - or @ gets a leading quote, so a spreadsheet does not run it." },
      sheet_name: { type: "string", title: "Sheet name", description: "xlsx: up to 31 characters. Defaults to Sheet1." },
      pretty: { type: "boolean", title: "Indent the JSON" },
      store: { type: "boolean", default: true, "x-show-default": true, title: "Keep it in the File Module", description: "On: the file is stored and the output carries its id. Off: only the content is returned, for the text formats." },
      access: { type: "string", enum: ["private", "public"], default: "private", title: "Access", description: "Public files get a URL anyone can open." },
    },
  },
  check: ({ format, delimiter, sheet_name, store }) => {
    const errors: string[] = []
    if (format !== undefined && typeof format === "string" && !format.startsWith("=") && !FORMATS.includes(format as Format)) errors.push(`parameters.format: use ${FORMATS.join(", ")}`)
    if (typeof delimiter === "string" && !delimiter.startsWith("=") && (delimiter.length !== 1 || /["\r\n]/.test(delimiter))) errors.push("parameters.delimiter: use one character that is not a quote or a line break")
    if (format === "xlsx" && store === false) errors.push("parameters.store: an Excel file must be kept in the File Module")
    if (typeof sheet_name === "string" && sheet_name.length > 31 && !sheet_name.startsWith("=")) errors.push("parameters.sheet_name: at most 31 characters")
    return errors
  },
  execute: async ({ parameters, input, container }) => {
    const format = parameters.format ?? "csv"
    if (!FORMATS.includes(format)) fail(`the format must be one of ${FORMATS.join(", ")}`)
    const type = TYPES[format]
    const header = parameters.header !== false
    let body: Buffer
    let rows: number | undefined

    if (format === "text") {
      const text = parameters.text ?? (typeof input === "string" ? input : undefined)
      if (typeof text !== "string") return fail("set the text of the file")
      body = Buffer.from(text, "utf8")
    } else if (format === "json") {
      const data = parameters.items === undefined || parameters.items === "" ? input : parameters.items
      const json = JSON.stringify(data, null, parameters.pretty ? 2 : 0)
      if (json === undefined) return fail("there is nothing to write")
      body = Buffer.from(json, "utf8")
      rows = Array.isArray(data) ? data.length : undefined
    } else {
      const items = listFrom("convert_to_file", parameters.items === "" ? undefined : parameters.items, input)
      if (items.length > MAX_ITEMS) fail(`at most ${MAX_ITEMS} rows are allowed`)
      const { columns, grid } = gridOf(items, parameters.columns, header)
      if (grid.reduce((sum, row) => sum + row.length, 0) > MAX_CELLS) fail(`at most ${MAX_CELLS} cells are allowed`)
      rows = items.length
      if (format === "csv") {
        const delimiter = parameters.delimiter ?? ","
        if (delimiter.length !== 1 || /["\r\n]/.test(delimiter)) fail("the delimiter must be one character that is not a quote or a line break")
        const asRows = items.map((item) => Object.fromEntries((columns.length ? columns : (item as unknown[]).map((_, i) => String(i))).map((name, i) => [name, flat(Array.isArray(item) ? item[i] : isObject(item) ? item[name] : item)])) as Record<string, string | number | null>)
        const names = columns.length ? columns : (items[0] as unknown[] | undefined)?.map((_, i) => String(i)) ?? []
        body = Buffer.from(formatCsv(names, asRows, { delimiter, header: header && columns.length > 0, neutralizeFormulas: parameters.neutralize_formulas !== false }), "utf8")
      } else {
        body = await writeXlsx(grid, parameters.sheet_name)
      }
    }
    if (body.length > MAX_UPLOAD_BYTES) fail(`the file would be larger than ${MAX_UPLOAD_BYTES / 1024 / 1024} MB`)

    const base = (parameters.filename?.trim() || "export").replace(/[\\/\0]/g, "_").replace(new RegExp(`\\.${type.extension}$`, "i"), "").slice(0, 150) || "export"
    const filename = `${base}.${type.extension}`
    const inline = format !== "xlsx" && body.length <= MAX_INLINE_CHARS ? { text: body.toString("utf8") } : {}
    if (parameters.store === false) {
      if (format === "xlsx") return fail("an Excel file must be kept in the File Module")
      return { output: { filename, mime_type: type.mime, size_bytes: body.length, ...(rows !== undefined ? { rows } : {}), ...inline }, logs: [`made ${filename} (${body.length} bytes), not stored`] }
    }
    const stored = await storeUpload(container, { filename, mime_type: type.mime, buffer: body }, parameters.access ?? "private")
    return { output: { file: stored, ...(rows !== undefined ? { rows } : {}), ...inline }, logs: [`made ${filename} (${body.length} bytes) in the File Module`] }
  },
}
