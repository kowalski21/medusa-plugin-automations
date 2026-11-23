import { posix } from "node:path"
import { MedusaError } from "@medusajs/framework/utils"
import type { SFTPWrapper } from "ssh2"
import { connectSftp, describeError } from "../../sftp-connection"
import { PRICE_SOURCE_KIND, PRODUCT_SOURCE_KIND } from "../../sync"
import type { NodeDefinition } from "../registry"
import { parseCsvItems } from "./csv"
import { MAX_ROWS, SOURCE_KIND } from "./inventory-sync"
import { getPath } from "./list-helpers"

const fail = (message: string): never => {
  throw new MedusaError(MedusaError.Types.INVALID_DATA, `sftp_source: ${message}`)
}

/** The same size the CSV Source accepts. A feed is at most 100 rows, so this is generous. */
const MAX_BYTES = 1_000_000

type SftpSourceParameters = { credential?: string; path?: string; format?: "csv" | "json"; delimiter?: string; rows_path?: string }

/**
 * Splits a remote path into a directory and a file name. The name may hold `*` (any characters) to match a
 * dated drop such as `stock-*.csv`; the directory may not, and nothing can climb out with `..`.
 */
export function parseRemotePath(path: unknown) {
  if (typeof path !== "string" || !path.trim()) return fail("path is required, such as /outgoing/stock.csv or outgoing/stock-*.csv")
  const full = path.trim()
  if (/\0/.test(full) || full.split("/").includes("..")) return fail("path must not contain \"..\"")
  const directory = posix.dirname(full)
  const name = posix.basename(full)
  if (directory.includes("*")) return fail("only the file name can use *, not the directory")
  if (!name || name === ".") return fail("path must end in a file name")
  return { directory, name }
}

const wildcard = (name: string) => new RegExp(`^${name.split("*").map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*")}$`)

const call = <T>(run: (done: (error: Error | null | undefined, value?: T) => void) => void) =>
  new Promise<T>((resolve, reject) => run((error, value) => error ? reject(error) : resolve(value as T)))

/** The file to read: the named one, or the most recently modified of those matching a `*` name. */
async function chooseFile(sftp: SFTPWrapper, directory: string, name: string) {
  if (!name.includes("*")) return { path: posix.join(directory, name), name }
  const entries = await call<{ filename: string; longname: string; attrs: { mtime: number } }[]>((done) => sftp.readdir(directory, done as any))
  const pattern = wildcard(name)
  // A long listing line starts with `-` for a regular file and `d` for a directory.
  const matches = entries.filter((entry) => pattern.test(entry.filename) && !entry.longname.startsWith("d"))
    .sort((a, b) => b.attrs.mtime - a.attrs.mtime || b.filename.localeCompare(a.filename))
  if (!matches.length) return fail(`no file in ${directory} matches ${name}`)
  return { path: posix.join(directory, matches[0].filename), name: matches[0].filename }
}

export const sftpSource: NodeDefinition<SftpSourceParameters> = {
  type: "sftp_source",
  label: "SFTP Source",
  description: "Reads a CSV or JSON feed file from an SFTP server. The file is only read, never moved or deleted.",
  attachmentKind: [SOURCE_KIND, PRICE_SOURCE_KIND, PRODUCT_SOURCE_KIND],
  parameters: {
    type: "object",
    required: ["credential", "path"],
    properties: {
      credential: {
        type: "string",
        "x-credential": true,
        "x-credential-type": "sftp",
        description: "Select an SFTP server under Automations > More > Credentials. The server must present the host key fingerprint saved there.",
      },
      path: { type: "string", title: "File path", description: "Such as /outgoing/stock.csv. A * in the file name, such as outgoing/stock-*.csv, picks the most recently modified match." },
      format: { enum: ["csv", "json"], default: "csv", "x-show-default": true, title: "Format" },
      delimiter: { type: "string", title: "CSV delimiter", description: "One character, a comma by default." },
      rows_path: { type: "string", title: "JSON rows path", description: "Where the list of rows is in the JSON, such as items. Empty if the file is the list." },
    },
  },
  check: ({ credential, path, format, delimiter }) => {
    const errors: string[] = []
    if (typeof credential !== "string" || !credential.trim()) errors.push("parameters.credential is required")
    if (typeof path === "string" && !path.startsWith("=")) {
      try { parseRemotePath(path) } catch (error) { errors.push(`parameters.path: ${(error as Error).message.replace("sftp_source: ", "")}`) }
    } else if (path === undefined || path === "") errors.push("parameters.path is required")
    if (format !== undefined && format !== "csv" && format !== "json" && !String(format).startsWith("=")) errors.push("parameters.format must be csv or json")
    if (typeof delimiter === "string" && !delimiter.startsWith("=") && (delimiter.length !== 1 || /["\r\n]/.test(delimiter))) {
      errors.push("parameters.delimiter: use a single character other than a quote or a line break")
    }
    return errors
  },
  execute: async ({ parameters, credentials, container, signal }) => {
    if (!credentials) throw new MedusaError(MedusaError.Types.NOT_ALLOWED, "sftp_source: credentials are not available here")
    if (!parameters.credential?.trim()) return fail("credential is required")
    const { directory, name } = parseRemotePath(parameters.path)
    const format = parameters.format ?? "csv"
    if (format !== "csv" && format !== "json") return fail("format must be csv or json")
    const delimiter = parameters.delimiter ?? ","
    if (delimiter.length !== 1 || /["\r\n]/.test(delimiter)) return fail("delimiter must be a single character other than a quote or a line break")

    const connection = await connectSftp(await credentials.get(parameters.credential.trim()), container, signal)
    const { sftp } = connection
    let file: { path: string; name: string }
    let text: string
    let size: number
    try {
      file = await chooseFile(sftp, directory, name)
      const stats = await call<{ size: number; isFile(): boolean }>((done) => sftp.stat(file.path, done as any))
      if (!stats.isFile()) return fail(`${file.path} is not a file`)
      if (stats.size > MAX_BYTES) return fail(`${file.path} is ${stats.size} bytes, over the ${MAX_BYTES / 1_000_000} MB limit for a feed`)
      const content = await call<Buffer>((done) => sftp.readFile(file.path, done as any))
      if (content.length > MAX_BYTES) return fail(`${file.path} is over the ${MAX_BYTES / 1_000_000} MB limit for a feed`)
      size = content.length
      text = content.toString("utf8").replace(/^﻿/, "")
    } catch (error) {
      if (error instanceof MedusaError) throw error
      throw new MedusaError(MedusaError.Types.UNEXPECTED_STATE, `sftp_source: could not read ${posix.join(directory, name)} on ${connection.host}: ${(error as { code?: number }).code === 2 ? "no such file" : describeError(error)}`)
    } finally {
      connection.close()
    }

    let rows: unknown
    if (format === "csv") {
      rows = parseCsvItems(text, delimiter, true)
    } else {
      let body: unknown
      try { body = JSON.parse(text) } catch { return fail(`${file.path} is not valid JSON`) }
      rows = parameters.rows_path ? getPath(body, parameters.rows_path) : body
      if (!Array.isArray(rows)) return fail(parameters.rows_path ? `${parameters.rows_path} is not a list in ${file.path}` : `${file.path} is not a list`)
    }
    if ((rows as unknown[]).length > MAX_ROWS) return fail(`the source must return up to ${MAX_ROWS} rows, ${file.path} has ${(rows as unknown[]).length}`)
    return {
      // JSON rows are read by path, like an ERP feed. CSV rows are plain text columns.
      output: { format: format === "csv" ? "csv" : "erp", rows, file: { path: file.path, size_bytes: size } },
      logs: [`Read ${(rows as unknown[]).length} row(s) from ${file.path}`],
    }
  },
}
