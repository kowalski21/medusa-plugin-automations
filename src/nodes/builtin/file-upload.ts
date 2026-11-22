import { createReadStream, promises as fs } from "node:fs"
import { isAbsolute, relative, resolve } from "node:path"
import { Readable, type Writable } from "node:stream"
import { pipeline } from "node:stream/promises"
import { MedusaError, Modules } from "@medusajs/framework/utils"
import type { NodeDefinition } from "../registry"
import { postgresBackupTempDirectory } from "./postgres-backup"

type FileUploadParameters = {
  file_path?: string
  content?: string
  content_encoding?: "utf8" | "base64"
  filename?: string
  mime_type?: string
  access?: "public" | "private"
}

const MAX_INLINE_BYTES = 10 * 1024 * 1024

function withinBackupDirectory(filePath: string) {
  const resolved = resolve(filePath)
  const rel = relative(postgresBackupTempDirectory, resolved)
  return isAbsolute(filePath) && rel !== "" && !rel.startsWith("..") && !isAbsolute(rel)
}

export const fileUploadNode: NodeDefinition<FileUploadParameters> = {
  type: "file_upload",
  label: "Upload file",
  description: "Uploads a file through Medusa's configured File Module provider.",
  simpleOnly: true,
  parameters: {
    type: "object",
    properties: {
      file_path: {
        type: "string",
        description: "Absolute path to a temporary artifact from PostgreSQL backup or S3 Download. Leave empty to use the incoming file_path.",
      },
      content: {
        type: "string",
        description: "Optional inline text or base64 content. If set, this is uploaded instead of a file_path.",
      },
      content_encoding: {
        type: "string",
        enum: ["utf8", "base64"],
        description: "Encoding for inline content. Defaults to utf8.",
      },
      filename: { type: "string", description: "Filename to store. Defaults to the incoming filename or uploaded file name." },
      mime_type: { type: "string", description: "MIME type. Defaults to application/octet-stream." },
      access: { type: "string", enum: ["public", "private"], description: "Provider access level. Defaults to private." },
    },
  },
  check: ({ file_path, content }) => {
    const problems: string[] = []
    if (file_path && content !== undefined) problems.push("Set either parameters.file_path or parameters.content, not both")
    return problems
  },
  execute: async ({ parameters, input, container }) => {
    const incoming = input && typeof input === "object" ? input as Record<string, unknown> : {}
    const filePath = parameters.file_path?.trim() || (typeof incoming.file_path === "string" ? incoming.file_path : "")
    const hasContent = typeof parameters.content === "string"
    if (!filePath && !hasContent) {
      throw new MedusaError(MedusaError.Types.INVALID_DATA, "file_upload: provide content or connect a node that produces a temporary file")
    }
    if (filePath && !withinBackupDirectory(filePath)) {
      throw new MedusaError(MedusaError.Types.INVALID_DATA, "file_upload: file_path must point to an artifact in the automation backup directory")
    }

    const encoding = parameters.content_encoding ?? "utf8"
    const contentBuffer = hasContent
      ? encoding === "base64" ? Buffer.from(parameters.content!, "base64") : Buffer.from(parameters.content!, "utf8")
      : undefined
    if (contentBuffer && contentBuffer.length > MAX_INLINE_BYTES) {
      throw new MedusaError(MedusaError.Types.INVALID_DATA, `file_upload: inline content cannot exceed ${MAX_INLINE_BYTES / 1024 / 1024} MB`)
    }

    let filename = parameters.filename?.trim()
      || (typeof incoming.filename === "string" ? incoming.filename : "")
      || (filePath ? filePath.split(/[\\/]/).pop()! : "upload.bin")
    filename = filename.replace(/[\\/\0]/g, "_").trim()
    if (!filename || filename === "." || filename === "..") {
      throw new MedusaError(MedusaError.Types.INVALID_DATA, "file_upload: filename is invalid")
    }
    const mimeType = parameters.mime_type?.trim()
      || (typeof incoming.mime_type === "string" ? incoming.mime_type : "application/octet-stream")
    const access = parameters.access ?? "private"
    const fileModule = container.resolve(Modules.FILE) as {
      getUploadStream(data: { filename: string; mimeType: string; access: "public" | "private" }): Promise<{
        writeStream: Writable
        promise: Promise<{ key?: string; url?: string }>
        fileKey: string
        url: string
      }>
    }
    const upload = await fileModule.getUploadStream({ filename, mimeType, access })
    try {
      const source = contentBuffer ? Readable.from(contentBuffer) : createReadStream(filePath)
      const [result] = await Promise.all([upload.promise, pipeline(source, upload.writeStream)])
      let sizeBytes = contentBuffer?.length
      if (filePath) {
        try {
          sizeBytes = (await fs.stat(filePath)).size
        } catch {
          // The upload result remains valid even if the local artifact has already disappeared.
        }
        const directory = resolve(filePath, "..")
        await fs.rm(directory, { recursive: true, force: true })
      }
      return {
        output: {
          id: result.key ?? upload.fileKey,
          url: result.url ?? upload.url,
          filename,
          mime_type: mimeType,
          access,
          size_bytes: sizeBytes ?? null,
        },
        logs: [`Uploaded ${filename} through the configured File Module provider`],
      }
    } catch (error) {
      upload.writeStream.destroy(error instanceof Error ? error : undefined)
      throw error
    }
  },
}
