import { S3Client } from "@aws-sdk/client-s3"
import { Upload } from "@aws-sdk/lib-storage"
import { createReadStream, promises as fs } from "node:fs"
import { isAbsolute, relative, resolve } from "node:path"
import { MedusaError } from "@medusajs/framework/utils"
import { s3ClientConfig } from "../../s3-connection"
import type { NodeDefinition } from "../registry"
import { postgresBackupTempDirectory } from "./postgres-backup"

type S3UploadParameters = {
  credential?: string
  bucket?: string
  key?: string
  file_path?: string
  content?: string
  content_encoding?: "utf8" | "base64"
  content_type?: string
  timeout_ms?: number
}

const DEFAULT_TIMEOUT_MS = 300_000
const MAX_TIMEOUT_MS = 3_600_000
const MAX_INLINE_BYTES = 10 * 1024 * 1024
const MAX_FILE_BYTES = 100 * 1024 * 1024 * 1024
const MIN_PART_SIZE = 5 * 1024 * 1024

function isWithin(parent: string, child: string) {
  const rel = relative(parent, child)
  return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel)
}

export const s3UploadNode: NodeDefinition<S3UploadParameters> = {
  type: "s3_upload",
  label: "S3-compatible upload",
  description: "Streams a file to AWS S3 or an S3-compatible storage service.",
  simpleOnly: true,
  parameters: {
    type: "object",
    required: ["credential", "bucket"],
    properties: {
      credential: {
        type: "string",
        "x-credential": true,
        "x-credential-type": "s3",
        description: "Select an S3 account under Automations > More > Credentials. Endpoint, region, keys, and path-style setting come from that account.",
      },
      bucket: { type: "string", description: "Destination bucket." },
      key: {
        type: "string",
        description: "Object key. Defaults to the incoming filename; uploading the same key replaces the existing object.",
      },
      file_path: {
        type: "string",
        description: "Absolute path to a temporary PostgreSQL backup artifact. Leave empty to use the incoming file_path.",
      },
      content: {
        type: "string",
        description: `Optional inline text or base64 content (up to ${MAX_INLINE_BYTES / 1024 / 1024} MB). Overrides file_path.`,
      },
      content_encoding: { type: "string", enum: ["utf8", "base64"], description: "Encoding for inline content. Defaults to utf8." },
      content_type: { type: "string", description: "Object MIME type. Defaults to the incoming mime_type or application/octet-stream." },
      timeout_ms: { type: "number", description: `Upload timeout in milliseconds. Defaults to ${DEFAULT_TIMEOUT_MS}; maximum ${MAX_TIMEOUT_MS}.` },
    },
  },
  check: ({ credential, bucket, key, file_path, content, timeout_ms }) => {
    const problems: string[] = []
    if (!credential?.trim()) problems.push("parameters.credential is required")
    if (!bucket?.trim()) problems.push("parameters.bucket is required")
    if (file_path && content !== undefined) problems.push("Set either parameters.file_path or parameters.content, not both")
    if (typeof timeout_ms === "number" && (!Number.isInteger(timeout_ms) || timeout_ms < 1 || timeout_ms > MAX_TIMEOUT_MS)) {
      problems.push(`parameters.timeout_ms must be a whole number from 1 to ${MAX_TIMEOUT_MS}`)
    }
    if (key !== undefined && (!key.trim() || Buffer.byteLength(key, "utf8") > 1024)) {
      problems.push("parameters.key must contain 1 to 1024 UTF-8 bytes")
    }
    return problems
  },
  execute: async ({ parameters, input, credentials, signal }) => {
    if (!credentials) throw new MedusaError(MedusaError.Types.NOT_ALLOWED, "s3_upload: credentials are not available here")
    if (!parameters.credential?.trim()) throw new MedusaError(MedusaError.Types.INVALID_DATA, "s3_upload: credential is required")
    if (!parameters.bucket?.trim()) throw new MedusaError(MedusaError.Types.INVALID_DATA, "s3_upload: bucket is required")

    const credential = await credentials.get(parameters.credential.trim())
    const connection = s3ClientConfig(credential)

    const incoming = input && typeof input === "object" ? input as Record<string, unknown> : {}
    const hasContent = typeof parameters.content === "string"
    const filePath = parameters.file_path?.trim() || (typeof incoming.file_path === "string" ? incoming.file_path : "")
    if (!hasContent && !filePath) {
      throw new MedusaError(MedusaError.Types.INVALID_DATA, "s3_upload: provide content or connect a PostgreSQL backup node")
    }

    let body: Buffer | ReturnType<typeof createReadStream>
    let sizeBytes: number
    let uploadFilePath: string | undefined
    if (hasContent) {
      if (parameters.content_encoding === "base64" && !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(parameters.content!)) {
        throw new MedusaError(MedusaError.Types.INVALID_DATA, "s3_upload: content is not valid base64")
      }
      body = parameters.content_encoding === "base64"
        ? Buffer.from(parameters.content!, "base64")
        : Buffer.from(parameters.content!, "utf8")
      sizeBytes = body.length
      if (sizeBytes > MAX_INLINE_BYTES) {
        throw new MedusaError(MedusaError.Types.INVALID_DATA, `s3_upload: inline content cannot exceed ${MAX_INLINE_BYTES / 1024 / 1024} MB`)
      }
    } else {
      if (!isAbsolute(filePath)) throw new MedusaError(MedusaError.Types.INVALID_DATA, "s3_upload: file_path must be an absolute path from a PostgreSQL backup node")
      const backupRoot = await fs.realpath(postgresBackupTempDirectory).catch(() => "")
      const actualPath = await fs.realpath(filePath).catch(() => "")
      if (!backupRoot || !actualPath || !isWithin(backupRoot, actualPath)) {
        throw new MedusaError(MedusaError.Types.NOT_ALLOWED, "s3_upload: file_path must point to a PostgreSQL backup artifact in the automation backup directory")
      }
      const stat = await fs.stat(actualPath)
      if (!stat.isFile()) throw new MedusaError(MedusaError.Types.INVALID_DATA, "s3_upload: file_path must point to a regular file")
      sizeBytes = stat.size
      if (sizeBytes > MAX_FILE_BYTES) throw new MedusaError(MedusaError.Types.INVALID_DATA, "s3_upload: file exceeds the 100 GB upload limit")
      uploadFilePath = actualPath
      body = createReadStream(actualPath)
    }

    const filename = parameters.key?.trim()
      || (typeof incoming.filename === "string" ? incoming.filename : "")
      || (uploadFilePath ? uploadFilePath.split(/[\\/]/).pop()! : "upload.bin")
    if (!filename || Buffer.byteLength(filename, "utf8") > 1024) {
      throw new MedusaError(MedusaError.Types.INVALID_DATA, "s3_upload: object key must contain 1 to 1024 UTF-8 bytes")
    }
    const contentType = parameters.content_type?.trim()
      || (typeof incoming.mime_type === "string" ? incoming.mime_type : "application/octet-stream")
    const timeoutMs = Math.min(Math.max(Math.trunc(Number(parameters.timeout_ms)) || DEFAULT_TIMEOUT_MS, 1), MAX_TIMEOUT_MS)
    const client = new S3Client(connection)
    const upload = new Upload({
      client,
      params: {
        Bucket: parameters.bucket.trim(),
        Key: filename,
        Body: body,
        ContentType: contentType,
      },
      queueSize: 4,
      partSize: Math.max(MIN_PART_SIZE, Math.ceil(sizeBytes / 9_999)),
      leavePartsOnError: false,
    })

    let timeoutFired = false
    const timeout = setTimeout(() => {
      timeoutFired = true
      void upload.abort()
    }, timeoutMs)
    timeout.unref?.()
    const onAbort = () => { void upload.abort() }
    signal?.addEventListener("abort", onAbort, { once: true })
    try {
      const result = await upload.done()
      if (timeoutFired) throw new MedusaError(MedusaError.Types.UNEXPECTED_STATE, `s3_upload: upload exceeded ${Math.ceil(timeoutMs / 1000)} seconds`)
      if (signal?.aborted) throw new MedusaError(MedusaError.Types.UNEXPECTED_STATE, "s3_upload: upload was canceled")
      if (uploadFilePath) await fs.rm(resolve(uploadFilePath, ".."), { recursive: true, force: true })
      return {
        output: {
          bucket: parameters.bucket.trim(),
          key: filename,
          etag: result.ETag ?? null,
          version_id: result.VersionId ?? null,
          size_bytes: sizeBytes,
          region: connection.region,
        },
        logs: [`Uploaded ${sizeBytes} bytes to S3-compatible storage`],
      }
    } catch (error) {
      await upload.abort().catch(() => undefined)
      if (timeoutFired) throw new MedusaError(MedusaError.Types.UNEXPECTED_STATE, `s3_upload: upload exceeded ${Math.ceil(timeoutMs / 1000)} seconds`)
      if (signal?.aborted) throw new MedusaError(MedusaError.Types.UNEXPECTED_STATE, "s3_upload: upload was canceled")
      throw error
    } finally {
      clearTimeout(timeout)
      signal?.removeEventListener("abort", onAbort)
      client.destroy()
    }
  },
}
