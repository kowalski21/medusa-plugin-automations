import { extname } from "node:path"
import { MedusaError } from "@medusajs/framework/utils"
import type { NodeDefinition, NodeExecuteArgs } from "../registry"
import { readUpload, removeUpload, MAX_UPLOAD_BYTES, type UploadedFile } from "../../uploads"
import { gridToCsv, parseCsvItems } from "./csv"
import { readXlsx } from "./xlsx-reader"
import { isObject } from "./list-helpers"

const MAX_TEXT_CHARS = 1_000_000
const MAX_CSV_CELLS = 250_000
const CSV_EXTENSIONS = [".csv", ".tsv", ".txt"]
const isWorkbook = (name: string, mime: string) => extname(name).toLowerCase() === ".xlsx" || /spreadsheetml\.sheet/i.test(mime)

const refuse = (node: string, message: string): never => {
  throw new MedusaError(MedusaError.Types.INVALID_DATA, `${node}: ${message}`)
}

/** What a run was started with: the files an admin user uploaded to it. A webhook, a schedule or an event carries none. */
export function uploadedFiles(args: NodeExecuteArgs<any>): UploadedFile[] {
  const data = isObject(args.trigger?.data) ? (args.trigger.data as Record<string, unknown>) : {}
  if (args.trigger?.type !== "manual") return []
  const found = new Map<string, UploadedFile>()
  for (const entry of [data.file, ...(Array.isArray(data.files) ? data.files : [])]) {
    if (isObject(entry) && typeof entry.id === "string" && typeof entry.filename === "string" && !found.has(entry.id)) {
      found.set(entry.id, { id: entry.id, filename: entry.filename, mime_type: String(entry.mime_type ?? "application/octet-stream"), size_bytes: Number(entry.size_bytes) || 0 })
    }
  }
  return [...found.values()]
}

/**
 * The file a node works on: the one it is told to use, or the first the run was started with. Either way it has to be one of the
 * files uploaded to this run, and its details are the ones recorded at upload, so data from a webhook or from an earlier node
 * cannot point it at some other stored file.
 */
export function pickUploadedFile(node: string, trigger: NodeExecuteArgs<any>["trigger"], wanted: unknown): UploadedFile {
  const uploaded = uploadedFiles({ trigger } as NodeExecuteArgs<any>)
  if (!uploaded.length) {
    return refuse(node, trigger?.type === "manual"
      ? "no file came with this run. Start it from the editor's Test run with a file, or POST one to /admin/automations/<id>/upload"
      : "a file only comes with a run an admin user starts with an upload")
  }
  if (wanted === undefined || wanted === null || wanted === "") return uploaded[0]
  const id = typeof wanted === "string" ? wanted : isObject(wanted) && typeof wanted.id === "string" ? wanted.id : undefined
  const match = uploaded.find((file) => file.id === id)
  if (!match) return refuse(node, "that is not one of the files uploaded to this run")
  return match
}

export const fileOf = (node: string, args: NodeExecuteArgs<any>): UploadedFile => pickUploadedFile(node, args.trigger, args.parameters.file)

async function readBuffer(node: string, args: NodeExecuteArgs<any>, file: UploadedFile, accepts: (name: string, mime: string) => boolean, what: string) {
  if (!accepts(file.filename, file.mime_type)) refuse(node, `"${file.filename}" is not ${what}`)
  const buffer = await readUpload(args.container, file.id)
  if (buffer.length > MAX_UPLOAD_BYTES) refuse(node, `the file is larger than ${MAX_UPLOAD_BYTES / 1024 / 1024} MB`)
  return buffer
}

async function readText(node: string, args: NodeExecuteArgs<any>, file: UploadedFile, accepts: (name: string, mime: string) => boolean, what: string) {
  const buffer = await readBuffer(node, args, file, accepts, what)
  let text: string
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(buffer)
  } catch {
    return refuse(node, `"${file.filename}" is not UTF-8 text`)
  }
  return { text, size: buffer.length }
}

/** Takes the file out of the File Module unless the node was told to keep it. Returns whether it is still there. */
async function finish(args: NodeExecuteArgs<any>, file: UploadedFile, keep: boolean | undefined) {
  if (keep === false) {
    await removeUpload(args.container, file.id)
    return false
  }
  return true
}

const fieldsOf = (args: NodeExecuteArgs<any>) =>
  isObject(args.trigger?.data) && isObject((args.trigger.data as any).fields) ? (args.trigger.data as any).fields : {}

const keepFile = {
  type: "boolean", default: true, "x-show-default": true, title: "Keep the file",
  description: "The upload stays in the File Module after the run. Turn it off to delete the file once this node has read it.",
} as const

type FileParameters = { allowed_extensions?: string; max_mb?: number; read_text?: boolean; keep_file?: boolean; file?: unknown }

export const uploadedFileNode: NodeDefinition<FileParameters> = {
  type: "uploaded_file",
  label: "Uploaded File",
  description: "Receives the file an admin user uploads to start this automation. The file is kept in the File Module, and text files come out as text.",
  parameters: {
    type: "object",
    properties: {
      allowed_extensions: { type: "string", title: "Allowed file types", description: "File extensions, comma separated, such as csv,json. Leave empty to accept any." },
      max_mb: { type: "number", title: "Largest size (MB)", description: `Refuses a bigger file. Up to ${MAX_UPLOAD_BYTES / 1024 / 1024}.` },
      read_text: { type: "boolean", default: true, "x-show-default": true, title: "Read it as text", description: `Puts the content in text when the file is UTF-8 text of up to ${MAX_TEXT_CHARS.toLocaleString("en")} characters.` },
      keep_file: keepFile,
      file: { title: "File", description: "Rarely needed: leave empty to use the first file this run was started with ($trigger.data.file). It must be one of the files uploaded to this run." },
    },
  },
  check: ({ max_mb }) => (typeof max_mb === "number" && (max_mb <= 0 || max_mb > MAX_UPLOAD_BYTES / 1024 / 1024) ? [`parameters.max_mb: use a number from 0 to ${MAX_UPLOAD_BYTES / 1024 / 1024}`] : []),
  execute: async (args) => {
    const file = fileOf("uploaded_file", args)
    const wanted = (args.parameters.allowed_extensions ?? "").split(",").map((e) => e.trim().replace(/^\./, "").toLowerCase()).filter(Boolean)
    if (wanted.length && !wanted.includes(extname(file.filename).slice(1).toLowerCase())) refuse("uploaded_file", `"${file.filename}" is not one of the allowed types (${wanted.join(", ")})`)
    if (args.parameters.max_mb && file.size_bytes > args.parameters.max_mb * 1024 * 1024) refuse("uploaded_file", `"${file.filename}" is larger than ${args.parameters.max_mb} MB`)
    let text: string | undefined
    if (args.parameters.read_text !== false) {
      try {
        const read = await readText("uploaded_file", args, file, () => true, "text")
        if (read.text.length <= MAX_TEXT_CHARS) text = read.text
      } catch {
        // Not text, or too big to put in a run: the file is still there to be used by its id.
      }
    }
    const kept = await finish(args, file, args.parameters.keep_file)
    return {
      output: { file: { ...file, kept }, ...(text !== undefined ? { text } : {}), fields: fieldsOf(args) },
      logs: [`received ${file.filename} (${file.size_bytes} bytes)${kept ? "" : ", deleted after reading"}`],
    }
  },
}

type CsvParameters = { sheet?: string | number; delimiter?: string; header?: boolean; required_columns?: string[]; keep_file?: boolean; file?: unknown }

export const uploadedCsvNode: NodeDefinition<CsvParameters> = {
  type: "uploaded_csv",
  label: "Uploaded CSV or Excel",
  description: "Receives a CSV or Excel (.xlsx) file an admin user uploads and turns it into rows. For Excel, the text is the sheet as CSV, so it works with a CSV Source too. Pass its text to a CSV Source of Inventory Sync, Price Sync or Product Import, or work with the rows directly.",
  parameters: {
    type: "object",
    properties: {
      sheet: { title: "Sheet (Excel)", description: "The name of the sheet, or its position (1 is the first). Leave empty for the first visible sheet. A date in Excel comes as its serial number, and a formula as the value Excel last saved." },
      delimiter: { type: "string", default: ",", "x-show-default": true, description: "One character between fields in a CSV file. Use ; or a tab for those files. Ignored for Excel." },
      header: { type: "boolean", default: true, "x-show-default": true, title: "First row is the header", description: "Uses the first row as field names. Turn it off to get a list of lists." },
      required_columns: { type: "array", items: { type: "string" }, title: "Required columns", description: "The upload is refused when one of these is missing from the header." },
      keep_file: keepFile,
      file: { title: "File", description: "Leave empty to use the file this run was started with ($trigger.data.file)." },
    },
  },
  check: ({ delimiter }) => (typeof delimiter === "string" && !delimiter.startsWith("=") && (delimiter.length !== 1 || /["\r\n]/.test(delimiter)) ? ["parameters.delimiter: use one character that is not a quote or a line break"] : []),
  execute: async (args) => {
    const file = fileOf("uploaded_csv", args)
    const accepts = (name: string, mime: string) => CSV_EXTENSIONS.includes(extname(name).toLowerCase()) || /csv|text\/plain/i.test(mime) || isWorkbook(name, mime)
    const header = args.parameters.header !== false
    let text: string
    let delimiter = args.parameters.delimiter ?? (extname(file.filename).toLowerCase() === ".tsv" ? "\t" : ",")
    let sheet: { sheet: string; sheets: string[] } | undefined
    if (isWorkbook(file.filename, file.mime_type)) {
      const book = await readXlsx(await readBuffer("uploaded_csv", args, file, accepts, "a CSV or Excel file"), { sheet: args.parameters.sheet, maxCells: MAX_CSV_CELLS })
      // A column nobody filled in (a stray cell far to the right leaves one) is left out, as it has no header to name it by.
      const used = (book.rows[0] ?? []).map((_, column) => book.rows.some((row) => row[column] !== ""))
      text = gridToCsv(book.rows.map((row) => row.filter((_, column) => used[column])))
      delimiter = ","
      sheet = { sheet: book.sheet, sheets: book.sheets }
    } else {
      text = (await readText("uploaded_csv", args, file, accepts, "a CSV or Excel file")).text
    }
    const rows = parseCsvItems(text, delimiter, header, MAX_CSV_CELLS) as unknown[]
    const first = (text.replace(/^\uFEFF/, "").split(/\r?\n/)[0] ?? "")
    const columns = header ? parseCsvItems(`${first}\n`, delimiter, false)[0] as string[] ?? [] : []
    const missing = header ? (args.parameters.required_columns ?? []).filter((name) => !columns.includes(name)) : []
    if (missing.length) refuse("uploaded_csv", `the file has no ${missing.map((m) => `"${m}"`).join(", ")} column (it has ${columns.join(", ") || "none"})`)
    if (!rows.length) refuse("uploaded_csv", "the file has no rows")
    const kept = await finish(args, file, args.parameters.keep_file)
    return {
      output: { file: { ...file, kept }, ...(sheet ?? {}), rows, count: rows.length, columns, ...(text.length <= MAX_TEXT_CHARS ? { text } : {}), fields: fieldsOf(args) },
      logs: [`received ${file.filename}: ${rows.length} row(s)${sheet ? ` from sheet "${sheet.sheet}"` : ""}${kept ? "" : ", deleted after reading"}`],
    }
  },
}

type FilesParameters = { allowed_extensions?: string; min_files?: number }

export const uploadedFilesNode: NodeDefinition<FilesParameters> = {
  type: "uploaded_files",
  label: "Uploaded Files",
  description: "Lists the files an admin user uploaded to start this automation (up to 10), without reading them. Loop over `files`, and give each node inside the loop file: ={{ $json }}.",
  parameters: {
    type: "object",
    properties: {
      allowed_extensions: { type: "string", title: "Allowed file types", description: "File extensions, comma separated, such as csv,xlsx. The run is refused if a file is of another type. Leave empty to accept any." },
      min_files: { type: "number", title: "At least this many files", description: "Refuses an upload with fewer. Defaults to 1." },
    },
  },
  check: ({ min_files }) => (typeof min_files === "number" && (!Number.isInteger(min_files) || min_files < 1 || min_files > 10) ? ["parameters.min_files: use a whole number from 1 to 10"] : []),
  execute: async (args) => {
    const files = uploadedFiles(args)
    if (!files.length) return refuse("uploaded_files", args.trigger?.type === "manual" ? "no files came with this run" : "files only come with a run an admin user starts with an upload")
    const wanted = (args.parameters.allowed_extensions ?? "").split(",").map((e) => e.trim().replace(/^\./, "").toLowerCase()).filter(Boolean)
    const wrong = wanted.length ? files.filter((file) => !wanted.includes(extname(file.filename).slice(1).toLowerCase())) : []
    if (wrong.length) refuse("uploaded_files", `${wrong.map((file) => `"${file.filename}"`).join(", ")} ${wrong.length === 1 ? "is" : "are"} not of the allowed types (${wanted.join(", ")})`)
    if (files.length < (args.parameters.min_files ?? 1)) refuse("uploaded_files", `${files.length} file(s) came, at least ${args.parameters.min_files} are needed`)
    return { output: { files, count: files.length, fields: fieldsOf(args) }, logs: [`received ${files.length} file(s): ${files.map((file) => file.filename).join(", ")}`] }
  },
}

const PDF_TIMEOUT_MS = 30_000
const MAX_PDF_PAGES = 200

type PdfParameters = { max_pages?: number; keep_file?: boolean; file?: unknown }

export const uploadedPdfNode: NodeDefinition<PdfParameters> = {
  type: "uploaded_pdf",
  label: "Uploaded PDF",
  description: "Receives a PDF an admin user uploads and reads its text, page by page. A scanned PDF that is only pictures has no text to read: this does not do OCR.",
  parameters: {
    type: "object",
    properties: {
      max_pages: { type: "number", default: 50, "x-show-default": true, title: "Most pages to read", description: `From the first page. Up to ${MAX_PDF_PAGES}. \`page_count\` still says how many the PDF has.` },
      keep_file: keepFile,
      file: { title: "File", description: "Leave empty to use the file this run was started with ($trigger.data.file). Inside a loop over Uploaded Files, use ={{ $json }}." },
    },
  },
  check: ({ max_pages }) => (typeof max_pages === "number" && (!Number.isInteger(max_pages) || max_pages < 1 || max_pages > MAX_PDF_PAGES) ? [`parameters.max_pages: use a whole number from 1 to ${MAX_PDF_PAGES}`] : []),
  execute: async (args) => {
    const file = fileOf("uploaded_pdf", args)
    const maxPages = args.parameters.max_pages ?? 50
    if (!Number.isInteger(maxPages) || maxPages < 1 || maxPages > MAX_PDF_PAGES) refuse("uploaded_pdf", `most pages must be a whole number from 1 to ${MAX_PDF_PAGES}`)
    const buffer = await readBuffer("uploaded_pdf", args, file, (name, mime) => extname(name).toLowerCase() === ".pdf" || /pdf/i.test(mime), "a PDF")
    if (buffer.subarray(0, 1024).indexOf("%PDF-") === -1) refuse("uploaded_pdf", `"${file.filename}" is not a PDF`)

    // The parser reads untrusted files: PDF.js's font evaluation is switched off, and a file that takes too long is given up on.
    // loaded here, not at start-up: it brings PDF.js and a native canvas with it
    const { PDFParse } = require("pdf-parse") as typeof import("pdf-parse")
    const parser = new PDFParse({ data: new Uint8Array(buffer), isEvalSupported: false } as any)
    let pages: { page: number; text: string }[]
    let pageCount: number
    try {
      const reading = (async () => {
        const info = await parser.getInfo()
        const text = await parser.getText({ first: maxPages })
        return { total: info.total as number, pages: text.pages.map((entry: { num: number; text: string }) => ({ page: entry.num, text: entry.text.trim() })) }
      })()
      const timeout = new Promise<never>((_, reject) => setTimeout(() => reject(new MedusaError(MedusaError.Types.INVALID_DATA, `uploaded_pdf: reading took longer than ${PDF_TIMEOUT_MS / 1000} seconds`)), PDF_TIMEOUT_MS).unref())
      const result = await Promise.race([reading, timeout])
      pages = result.pages
      pageCount = result.total
    } catch (error: any) {
      if (error instanceof MedusaError) throw error
      return refuse("uploaded_pdf", /password/i.test(String(error?.name) + String(error?.message)) ? "the PDF is password protected" : `the PDF could not be read (${String(error?.message ?? error).slice(0, 120)})`)
    } finally {
      await parser.destroy().catch(() => undefined)
    }

    let text = pages.map((entry) => entry.text).join("\n\n")
    let truncated = pages.length < pageCount
    if (text.length > MAX_TEXT_CHARS) {
      // a run keeps what a node returns, so very long text is cut at a page boundary
      let used = 0
      const keep = pages.filter((entry) => (used += entry.text.length + 2) <= MAX_TEXT_CHARS)
      pages = keep
      text = keep.map((entry) => entry.text).join("\n\n")
      truncated = true
    }
    const kept = await finish(args, file, args.parameters.keep_file)
    const hasText = text.trim().length > 0
    return {
      output: { file: { ...file, kept }, page_count: pageCount, pages, text, has_text: hasText, truncated, fields: fieldsOf(args) },
      logs: [`read ${pages.length} of ${pageCount} page(s) of ${file.filename}${hasText ? "" : "; it has no text (a scan?)"}${truncated ? "; the rest was left out" : ""}`],
    }
  },
}
