import { constants, createWriteStream, promises as fs } from "node:fs"
import { join, posix } from "node:path"
import { Readable, Transform } from "node:stream"
import { pipeline } from "node:stream/promises"
import { createGunzip, createGzip } from "node:zlib"
import { MedusaError } from "@medusajs/framework/utils"
import { openPromise } from "yauzl"
import { ZipFile } from "yazl"
import type { NodeDefinition } from "../registry"
import { createArtifactDirectory, resolveArtifactFile } from "./file-artifacts"

type Artifact = { file_path: string; filename: string; size_bytes: number; mime_type?: string; entry_name?: string }
type Parameters = {
  operation?: "compress" | "decompress"
  format?: "auto" | "gzip" | "zip"
  files?: unknown[]
  filename?: string
  max_size_mb?: number
}

const MAX_ENTRIES = 100
const DEFAULT_LIMIT_MB = 1024
const MAX_LIMIT_MB = 10240
const fail = (message: string): never => {
  throw new MedusaError(MedusaError.Types.INVALID_DATA, `compression: ${message}`)
}

function baseName(name: string) {
  const value = posix.basename(name.replaceAll("\\", "/"))
  if (!value.trim() || value === "." || value === ".." || /[\x00-\x1f:]/.test(value) || Buffer.byteLength(value) > 255) {
    return fail("use a valid filename of at most 255 UTF-8 bytes")
  }
  return value
}

async function sourceFile(input: unknown): Promise<Artifact> {
  const artifact = input as Partial<Artifact> | null | undefined
  if (typeof artifact?.file_path !== "string") return fail("connect a node that produces a managed file")
  const filePath = await resolveArtifactFile(artifact.file_path)
  const stat = await fs.stat(filePath)
  if (!stat.isFile()) return fail("the input must be a regular file")
  return { file_path: filePath, filename: baseName(typeof artifact.filename === "string" ? artifact.filename : filePath), size_bytes: stat.size }
}

async function fileStream(file: string, signal?: AbortSignal) {
  signal?.throwIfAborted()
  const handle = await fs.open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  if (!(await handle.stat()).isFile()) {
    await handle.close()
    return fail("the input must be a regular file")
  }
  return handle.createReadStream({ signal })
}

function counter(limit: number) {
  let bytes = 0
  const stream = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      bytes += chunk.length
      if (bytes > limit) callback(new Error("Compression size limit exceeded"))
      else callback(null, chunk)
    },
  })
  return { stream, size: () => bytes }
}

export const compressionNode: NodeDefinition<Parameters> = {
  type: "compression",
  label: "Compression",
  description: "Compress managed files or unpack a ZIP or Gzip archive.",
  simpleOnly: true,
  parameters: {
    type: "object",
    properties: {
      operation: {
        title: "Operation", type: "string", enum: ["compress", "decompress"], default: "compress", "x-show-default": true,
        "x-enum-labels": { compress: "Compress", decompress: "Decompress" },
      },
      format: {
        title: "Format", type: "string", enum: ["auto", "gzip", "zip"], default: "auto", "x-show-default": true,
        "x-enum-labels": { auto: "Auto", gzip: "Gzip", zip: "ZIP" },
        description: "Auto picks Gzip for one input or ZIP for several. Decompress uses the archive filename.",
      },
      files: {
        title: "Files", type: "array", items: {}, "x-operations": ["compress"],
        description: "Optional list of managed file objects. Defaults to the incoming file or incoming files list.",
      },
      filename: { title: "Output filename", type: "string", description: "Name of the archive or the decompressed Gzip file." },
      max_size_mb: { title: "Size limit (MiB)", type: "number", description: "Maximum total input and output size. Defaults to 1024; maximum 10240." },
    },
  },
  check: ({ max_size_mb }) => typeof max_size_mb === "number" &&
    (!Number.isInteger(max_size_mb) || max_size_mb < 1 || max_size_mb > MAX_LIMIT_MB)
    ? [`parameters.max_size_mb must be a whole number from 1 to ${MAX_LIMIT_MB}`]
    : [],
  execute: async ({ parameters, input, signal }) => {
    const operation = parameters.operation ?? "compress"
    const format = parameters.format ?? "auto"
    const sizeMb = parameters.max_size_mb ?? DEFAULT_LIMIT_MB
    if (!Number.isInteger(sizeMb) || sizeMb < 1 || sizeMb > MAX_LIMIT_MB) return fail("invalid size limit")
    if (operation !== "compress" && operation !== "decompress") return fail("unknown operation")
    if (format !== "auto" && format !== "gzip" && format !== "zip") return fail("unknown format")
    const limit = sizeMb * 1024 * 1024
    const directories: string[] = []

    async function target() {
      signal?.throwIfAborted()
      const directory = await createArtifactDirectory()
      directories.push(directory)
      return join(directory, "object")
    }

    async function save(file: string, stream: Readable, allowance: number, transform?: Transform) {
      const output = createWriteStream(file, { flags: "wx", mode: 0o600 })
      const measured = counter(allowance)
      if (transform) await pipeline(stream, transform, measured.stream, output, { signal })
      else await pipeline(stream, measured.stream, output, { signal })
      return measured.size()
    }

    try {
      if (operation === "compress") {
        const incomingFiles = Array.isArray(input) ? input : (input as { files?: unknown[] } | null)?.files
        const sources = parameters.files ?? incomingFiles ?? [input]
        if (!Array.isArray(sources) || sources.length < 1 || sources.length > MAX_ENTRIES) return fail(`provide 1 to ${MAX_ENTRIES} files`)
        const files = await Promise.all(sources.map(sourceFile))
        if (files.reduce((total, file) => total + file.size_bytes, 0) > limit) return fail("input exceeds the size limit")
        const selectedFormat = format === "auto" ? (files.length === 1 ? "gzip" : "zip") : format
        if (selectedFormat === "gzip" && files.length !== 1) return fail("Gzip compresses one file; select ZIP for several")
        if (selectedFormat === "zip" && new Set(files.map((file) => file.filename)).size !== files.length) {
          return fail("ZIP inputs must have distinct filenames")
        }
        const filename = baseName(parameters.filename ?? (selectedFormat === "gzip" ? `${files[0].filename}.gz` : "archive.zip"))
        const filePath = await target()
        let size: number
        if (selectedFormat === "gzip") {
          size = await save(filePath, await fileStream(files[0].file_path, signal), limit, createGzip())
        } else {
          const archive = new ZipFile()
          const output = archive.outputStream as Readable
          archive.on("error", (error) => output.destroy(error))
          let activeInput: Readable | undefined
          output.once("close", () => activeInput?.destroy())
          for (const file of files) {
            archive.addReadStreamLazy(file.filename, { size: file.size_bytes }, (callback) => {
              void fileStream(file.file_path, signal).then((stream) => {
                activeInput = stream
                stream.on("error", (error) => output.destroy(error))
                if (output.destroyed) stream.destroy()
                else callback(null, stream)
              }, (error) => output.destroy(error))
            })
          }
          archive.end()
          size = await save(filePath, output, limit)
        }
        return { output: { file_path: filePath, filename, size_bytes: size, mime_type: selectedFormat === "gzip" ? "application/gzip" : "application/zip" } }
      }

      const file = await sourceFile(input)
      if (file.size_bytes > limit) return fail("input exceeds the size limit")
      const selectedFormat = format === "auto"
        ? (/\.zip$/i.test(file.filename) ? "zip" : /\.(gz|gzip)$/i.test(file.filename) ? "gzip" : undefined)
        : format
      if (!selectedFormat) return fail("choose ZIP or Gzip when the filename has no recognized extension")
      if (selectedFormat === "gzip") {
        const inferred = file.filename.replace(/\.(gz|gzip)$/i, "")
        const filename = baseName(parameters.filename ?? (inferred === file.filename || !inferred ? "decompressed" : inferred))
        const filePath = await target()
        const size = await save(filePath, await fileStream(file.file_path, signal), limit, createGunzip())
        return { output: { file_path: filePath, filename, size_bytes: size } }
      }

      const archive = await openPromise(file.file_path, { strictFileNames: true, validateEntrySizes: true, autoClose: false })
      const files: Artifact[] = []
      let total = 0
      try {
        if (archive.entryCount > MAX_ENTRIES) return fail(`ZIP archives may contain up to ${MAX_ENTRIES} entries`)
        for await (const entry of archive.eachEntry()) {
          signal?.throwIfAborted()
          if (entry.fileName.endsWith("/")) continue
          const mode = (entry.externalFileAttributes >>> 16) & 0o170000
          if (mode !== 0 && mode !== 0o100000) return fail("ZIP entries must be regular files")
          if (entry.uncompressedSize > limit - total) return fail("expanded ZIP exceeds the size limit")
          const filename = baseName(entry.fileName)
          const filePath = await target()
          const size = await save(filePath, await archive.openReadStreamPromise(entry), limit - total)
          files.push({ file_path: filePath, filename, size_bytes: size, entry_name: entry.fileName })
          total += size
        }
      } finally {
        archive.close()
      }
      return { output: { ...(files.length === 1 ? files[0] : {}), files, count: files.length } }
    } catch (error) {
      await Promise.allSettled(directories.map((directory) => fs.rm(directory, { recursive: true, force: true })))
      throw error
    }
  },
}
