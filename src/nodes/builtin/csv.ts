import { MedusaError } from "@medusajs/framework/utils"
import type { NodeDefinition } from "../registry"
import { MAX_ITEMS, getPath, isObject, listFrom } from "./list-helpers"

type CsvParameters = {
  operation?: string
  text?: unknown
  items?: unknown
  delimiter?: string
  header?: boolean
  columns?: string[]
}

const MAX_BYTES = 10 * 1024 * 1024

const fail = (message: string): never => {
  throw new MedusaError(MedusaError.Types.INVALID_DATA, `csv: ${message}`)
}

/** RFC 4180: quoted fields may hold the delimiter, quotes ("") and line breaks. */
export function parseCsv(text: string, delimiter: string, maxCells = Infinity): string[][] {
  const rows: string[][] = []
  let row: string[] = []
  let field = ""
  let quoted = false
  let touched = false
  let cells = 0
  const endField = () => {
    if (++cells > maxCells) fail(`at most ${maxCells} cells are allowed`)
    row.push(field)
  }
  const endRow = () => {
    endField()
    if (row.length > 1 || row[0] !== "") rows.push(row)
    if (rows.length > MAX_ITEMS) fail(`at most ${MAX_ITEMS} rows are allowed`)
    row = []
    field = ""
    touched = false
  }
  const source = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text
  for (let i = 0; i < source.length; i++) {
    const char = source[i]
    if (quoted) {
      if (char === '"') {
        if (source[i + 1] === '"') { field += '"'; i++ }
        else quoted = false
      } else field += char
    } else if (char === '"' && field === "") {
      quoted = true
      touched = true
    } else if (char === delimiter) {
      endField()
      field = ""
      touched = true
    } else if (char === "\n" || char === "\r") {
      if (char === "\r" && source[i + 1] === "\n") i++
      endRow()
    } else field += char
  }
  if (quoted) fail("a quoted field is not closed")
  if (touched || field !== "" || row.length) endRow()
  return rows
}

export function parseCsvItems(text: string, delimiter: string, header: boolean, maxCells = Infinity) {
  const rows = parseCsv(text, delimiter, maxCells)
  if (!header) return rows
  const [names = [], ...body] = rows
  if (names.length * body.length > maxCells) fail(`the result exceeds the ${maxCells} cell limit`)
  const seen = new Set<string>()
  for (const name of names) {
    if (name === "" || seen.has(name)) return fail(`column names must be filled in and different; "${name}" is not`)
    seen.add(name)
  }
  return body.map((row) => Object.fromEntries(names.map((name, i) => [name, row[i] ?? ""])))
}

const cell = (value: unknown, delimiter: string): string => {
  const text = value === undefined || value === null ? "" : typeof value === "object" ? JSON.stringify(value) : String(value)
  return text.includes(delimiter) || /["\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
}

export const csvNode: NodeDefinition<CsvParameters> = {
  type: "csv",
  label: "CSV",
  description: "Turns CSV text into a list of items (parse), or a list of items into CSV text (stringify). Every parsed value is text.",
  parameters: {
    type: "object",
    required: ["operation"],
    properties: {
      operation: { enum: ["parse", "stringify"], description: "parse: text to a list. stringify: a list to text." },
      text: { description: "parse: the CSV text, such as ={{ $json.body }}. Empty uses the input." },
      items: { description: "stringify: the list to write, such as ={{ $json.rows }}. Empty uses the input." },
      delimiter: { type: "string", description: "One character between fields (default a comma; use ; or a tab for other files)." },
      header: { type: "boolean", description: "parse: the first row holds the column names (default true), so each item is an object. Off gives a list of lists. stringify: write the names as the first row (default true)." },
      columns: { type: "array", items: { type: "string" }, description: "stringify: the fields to write, in order, such as customer.email. Empty uses the fields of the first item." },
    },
  },
  check: ({ delimiter }) =>
    typeof delimiter === "string" && !delimiter.startsWith("=") && (delimiter.length !== 1 || delimiter === '"' || delimiter === "\n" || delimiter === "\r")
      ? ["parameters.delimiter: use a single character other than a quote or a line break"]
      : [],
  execute: ({ parameters, input }) => {
    const delimiter = parameters.delimiter ?? ","
    if (delimiter.length !== 1 || delimiter === '"' || delimiter === "\n" || delimiter === "\r") fail("delimiter must be a single character other than a quote or a line break")
    const header = parameters.header !== false

    if (parameters.operation === "parse") {
      const text = parameters.text === undefined || parameters.text === null || parameters.text === "" ? input : parameters.text
      if (typeof text !== "string") return fail("parse needs text")
      if (Buffer.byteLength(text, "utf8") > MAX_BYTES) return fail("the text exceeds the 10 MB limit")
      const items = parseCsvItems(text, delimiter, header)
      return { output: items, logs: [`parsed ${items.length} rows`] }
    }

    if (parameters.operation === "stringify") {
      const items = listFrom("csv", parameters.items, input)
      const columns = (parameters.columns ?? []).filter((c) => typeof c === "string" && c)
      const fields = columns.length ? columns : items.length && isObject(items[0]) ? Object.keys(items[0]) : []
      const lines: string[] = []
      if (header && fields.length) lines.push(fields.map((f) => cell(f, delimiter)).join(delimiter))
      for (const item of items) {
        lines.push(
          fields.length
            ? fields.map((f) => cell(isObject(item) ? getPath(item, f) : undefined, delimiter)).join(delimiter)
            : Array.isArray(item) ? item.map((v) => cell(v, delimiter)).join(delimiter) : cell(item, delimiter)
        )
      }
      const text = lines.join("\r\n")
      if (Buffer.byteLength(text, "utf8") > MAX_BYTES) return fail("the result exceeds the 10 MB limit")
      return { output: text, logs: [`wrote ${items.length} rows`] }
    }

    return fail("operation must be parse or stringify")
  },
}

/**
 * Writes rows as CSV text with the same quoting as the CSV node. With `neutralizeFormulas`, a text cell that
 * starts with `=`, `+`, `-` or `@` (or a tab or carriage return) gets a leading apostrophe, so a spreadsheet
 * shows it as text instead of running it as a formula. Numbers are left alone, so a negative number stays one.
 */
/** Rows of text as CSV text, quoting where a field needs it. */
export const gridToCsv = (grid: string[][], delimiter = ","): string => grid.map((row) => row.map((value) => cell(value, delimiter)).join(delimiter)).join("\r\n") + "\r\n"

export function formatCsv(
  columns: string[],
  rows: Record<string, string | number | null | undefined>[],
  { delimiter = ",", header = true, neutralizeFormulas = true }: { delimiter?: string; header?: boolean; neutralizeFormulas?: boolean } = {}
): string {
  const write = (value: string | number | null | undefined) =>
    cell(neutralizeFormulas && typeof value === "string" && /^[=+\-@\t\r]/.test(value) ? `'${value}` : value, delimiter)
  const lines = rows.map((row) => columns.map((column) => write(row[column])).join(delimiter))
  return [...(header ? [columns.map((column) => cell(column, delimiter)).join(delimiter)] : []), ...lines].join("\r\n") + "\r\n"
}
