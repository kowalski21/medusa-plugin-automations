import { constants, promises as fs } from "node:fs"
import { extname } from "node:path"
import { MedusaError } from "@medusajs/framework/utils"
import type { NodeDefinition } from "../registry"
import { parseCsvItems } from "./csv"
import { resolveArtifactFile } from "./file-artifacts"

type Parameters = {
  format?: "auto" | "csv" | "json"
  file_path?: string
  delimiter?: string
  header?: boolean
}

const MAX_BYTES = 10 * 1024 * 1024
const MAX_CSV_CELLS = 250_000
const fail = (message: string): never => {
  throw new MedusaError(MedusaError.Types.INVALID_DATA, `extract_from_file: ${message}`)
}

function validDelimiter(delimiter: string) {
  return delimiter.length === 1 && !/["\r\n]/.test(delimiter)
}

async function readArtifact(path: string, signal?: AbortSignal) {
  const filePath = await resolveArtifactFile(path)
  const handle = await fs.open(filePath, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const stat = await handle.stat()
    if (!stat.isFile()) return fail("the path must point to a regular file")
    if (stat.size > MAX_BYTES) return fail("the file exceeds the 10 MiB limit")

    const chunks: Buffer[] = []
    let bytes = 0
    for await (const chunk of handle.createReadStream({ autoClose: false, end: MAX_BYTES, signal })) {
      bytes += chunk.length
      if (bytes > MAX_BYTES) return fail("the file exceeds the 10 MiB limit")
      chunks.push(chunk)
    }
    try {
      return new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks, bytes))
    } catch {
      return fail("the file must be UTF-8 text")
    }
  } finally {
    await handle.close()
  }
}

function detectFormat(filename: string, mimeType: string): "csv" | "json" | undefined {
  const extension = extname(filename).toLowerCase()
  if (extension === ".csv" || extension === ".json") return extension === ".csv" ? "csv" : "json"
  const mime = mimeType.split(";")[0].trim().toLowerCase()
  if (mime === "text/csv" || mime === "application/csv") return "csv"
  if (mime === "application/json" || mime.endsWith("+json")) return "json"
}

export const extractFromFileNode: NodeDefinition<Parameters> = {
  type: "extract_from_file",
  label: "Extract From File",
  description: "Reads a CSV or JSON file from a previous node and outputs its parsed contents.",
  simpleOnly: true,
  parameters: {
    type: "object",
    properties: {
      format: {
        title: "Format", type: "string", enum: ["auto", "csv", "json"], default: "auto",
        "x-show-default": true, "x-enum-labels": { auto: "Auto-detect", csv: "CSV", json: "JSON" },
        description: "Auto-detect uses the filename or content type.",
      },
      file_path: { title: "File path", type: "string", description: "Defaults to the incoming file_path from S3 Download." },
      delimiter: { title: "CSV delimiter", type: "string", description: "Single character between fields. Defaults to a comma." },
      header: { title: "CSV has headers", type: "boolean", description: "Uses the first row as field names by default. Turn off to return arrays of cells." },
    },
  },
  check: ({ delimiter }) => typeof delimiter === "string" && !delimiter.startsWith("=") && !validDelimiter(delimiter)
    ? ["parameters.delimiter: use one character other than a quote or a line break"]
    : [],
  execute: async ({ parameters, input, signal }) => {
    const incoming = input && typeof input === "object" ? input as Record<string, unknown> : {}
    const path = parameters.file_path ?? incoming.file_path
    if (typeof path !== "string" || !path) return fail("connect an S3 Download node or provide a managed file path")
    const filename = typeof incoming.filename === "string" ? incoming.filename : path
    const mimeType = typeof incoming.mime_type === "string" ? incoming.mime_type : ""
    const format = parameters.format === undefined || parameters.format === "auto"
      ? detectFormat(filename, mimeType)
      : parameters.format
    if (format !== "csv" && format !== "json") return fail("choose CSV or JSON when the format cannot be detected")

    const text = await readArtifact(path, signal)
    if (format === "csv") {
      const delimiter = parameters.delimiter ?? ","
      if (typeof delimiter !== "string" || !validDelimiter(delimiter)) return fail("use one character as the CSV delimiter")
      const output = parseCsvItems(text, delimiter, parameters.header !== false, MAX_CSV_CELLS)
      return { output, logs: [`Extracted ${output.length} CSV rows`] }
    }
    try {
      return { output: JSON.parse(text), logs: ["Extracted JSON"] }
    } catch {
      return fail("the file contains invalid JSON")
    }
  },
}
