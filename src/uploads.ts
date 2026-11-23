import { Readable, type Writable } from "node:stream"
import { pipeline } from "node:stream/promises"
import { MedusaError, Modules } from "@medusajs/framework/utils"
import type { MedusaContainer } from "@medusajs/framework/types"

/** The most one file may be, how many go in one upload, and all of them together. */
export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024
export const MAX_UPLOAD_FILES = 10
export const MAX_UPLOAD_TOTAL_BYTES = 50 * 1024 * 1024

/** What the trigger data carries about an uploaded file, as `$trigger.data.file`. */
export type UploadedFile = { id: string; filename: string; mime_type: string; size_bytes: number }

type FileModule = {
  getUploadStream(data: { filename: string; mimeType: string; access: "private" | "public" }): Promise<{ writeStream: Writable; promise: Promise<{ key?: string; url?: string }>; fileKey: string; url?: string }>
  getAsBuffer(id: string): Promise<Buffer>
  deleteFiles(ids: string[]): Promise<void>
}

const files = (container: MedusaContainer) => container.resolve(Modules.FILE) as unknown as FileModule

/** A name that is safe to keep: no directories, no control characters, not empty. */
export function cleanFilename(name: unknown): string {
  const base = String(name ?? "").split(/[\\/]/).pop()!.replace(/[\0-\x1f]/g, "").trim()
  return base && base !== "." && base !== ".." ? base.slice(0, 200) : "upload.bin"
}

/** Keeps an uploaded file in the File Module, private unless asked otherwise. */
export async function storeUpload(container: MedusaContainer, file: { filename: string; mime_type: string; buffer: Buffer }, access: "private" | "public" = "private"): Promise<UploadedFile & { url?: string }> {
  if (file.buffer.length > MAX_UPLOAD_BYTES) throw new MedusaError(MedusaError.Types.INVALID_DATA, `The file is larger than ${MAX_UPLOAD_BYTES / 1024 / 1024} MB`)
  const filename = cleanFilename(file.filename)
  const mimeType = file.mime_type || "application/octet-stream"
  // A stream, not createFiles: providers read a content string in different ways (the local one takes "text/csv" and anything with
  // "xml" in its type as UTF-8, S3 as binary), which corrupts a workbook or an accented name. A stream writes exact bytes.
  const upload = await files(container).getUploadStream({ filename, mimeType, access })
  try {
    const [result] = await Promise.all([upload.promise, pipeline(Readable.from(file.buffer), upload.writeStream)])
    return { id: result.key ?? upload.fileKey, filename, mime_type: mimeType, size_bytes: file.buffer.length, ...(access === "public" && (result.url ?? upload.url) ? { url: result.url ?? upload.url } : {}) }
  } catch (error) {
    upload.writeStream.destroy(error instanceof Error ? error : undefined)
    throw error
  }
}

export const readUpload = (container: MedusaContainer, id: string) => files(container).getAsBuffer(id)
export const removeUpload = (container: MedusaContainer, id: string) => files(container).deleteFiles([id])
