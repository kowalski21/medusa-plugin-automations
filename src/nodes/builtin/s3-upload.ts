import { GetObjectCommand, HeadObjectCommand, ListObjectsV2Command, S3Client } from "@aws-sdk/client-s3"
import { Upload } from "@aws-sdk/lib-storage"
import { randomBytes } from "node:crypto"
import { createReadStream, createWriteStream, promises as fs } from "node:fs"
import { isAbsolute, posix, relative, resolve } from "node:path"
import { MedusaError } from "@medusajs/framework/utils"
import { s3ClientConfig } from "../../s3-connection"
import { readUpload, removeUpload } from "../../uploads"
import type { NodeDefinition } from "../registry"
import { BACKUP_DIRECTORY, createArtifactDirectory } from "./file-artifacts"
import { pickUploadedFile } from "./uploaded-file"
import { Readable, Transform } from "node:stream"
import { pipeline } from "node:stream/promises"

const OPERATIONS = ["upload", "list", "metadata", "download"] as const
const OPERATION_LABELS = { upload: "Upload", list: "List", metadata: "Get metadata", download: "Download" }
type S3Parameters = {
  operation?: typeof OPERATIONS[number]
  prefix?: string
  continuation_token?: string
  limit?: number
  max_download_mb?: number
  credential?: string
  bucket?: string
  key?: string
  file_path?: string
  file?: unknown
  remove_after_upload?: boolean
  unique_key?: boolean
  content?: string
  content_encoding?: "utf8" | "base64"
  content_type?: string
  timeout_ms?: number
}

const DEFAULT_TIMEOUT_MS = 300_000
const MAX_TIMEOUT_MS = 3_600_000
const MAX_INLINE_BYTES = 10 * 1024 * 1024
const MAX_FILE_BYTES = 100 * 1024 * 1024 * 1024
const DEFAULT_DOWNLOAD_MB = 1024
const MAX_DOWNLOAD_MB = 10240
const MIN_PART_SIZE = 5 * 1024 * 1024

function isWithin(parent: string, child: string) {
  const rel = relative(parent, child)
  return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel)
}

export const s3UploadNode: NodeDefinition<S3Parameters> = {
  type: "s3_upload",
  label: "S3 storage",
  description: "Upload, list, inspect, or download objects in S3-compatible storage.",
  simpleOnly: true,
  parameters: {
    type: "object",
    required: ["credential", "bucket"],
    properties: {
      operation: {
        type: "string", title: "Operation", enum: [...OPERATIONS], default: "upload", "x-show-default": true,
        "x-enum-labels": OPERATION_LABELS,
      },
      credential: {
        type: "string",
        "x-credential": true,
        "x-credential-type": "s3",
        description: "Select an S3 account under Automations > More > Credentials. Endpoint, region, keys, and path-style setting come from that account.",
      },
      bucket: { type: "string", description: "Bucket to use for this operation." },
      key: {
        type: "string",
        "x-operations": ["upload", "metadata", "download"],
        "x-show-for-operations": ["metadata", "download"],
        description: "Object key. Metadata and download can also use the incoming key. Upload defaults to the incoming filename.",
      },
      prefix: { type: "string", "x-operations": ["list"], description: "Only list objects with this key prefix." },
      continuation_token: { type: "string", "x-operations": ["list"], description: "Token returned by the previous list page." },
      limit: { type: "number", "x-operations": ["list"], description: "Objects per page, from 1 to 1000. Defaults to 100." },
      max_download_mb: { type: "number", "x-operations": ["download"], description: "Local download limit in MiB. Defaults to 1024; maximum 10240." },
      file_path: {
        "x-operations": ["upload"],
        type: "string",
        description: "Path to a temporary artifact from PostgreSQL backup or S3 Download. Leave empty to use the incoming file_path.",
      },
      file: {
        "x-operations": ["upload"],
        title: "Uploaded file",
        description: "A file an admin user uploaded to this run (up to 10 MB), such as ={{ $json.file }}. Leave empty to use the one coming from an Uploaded File node. The key and content type default to its name and type.",
      },
      unique_key: {
        "x-operations": ["upload"],
        type: "boolean", default: false, title: "Make the key unique",
        description: "Adds a random suffix before the extension (report.pdf becomes report-3f9a1c2b.pdf), so files with the same name never overwrite each other. The key in the output is the one used.",
      },
      remove_after_upload: {
        "x-operations": ["upload"],
        type: "boolean", default: false, title: "Remove it from the File Module",
        description: "Deletes the uploaded file from the File Module once it is in the bucket.",
      },
      content: {
        "x-operations": ["upload"],
        type: "string",
        description: `Optional inline text or base64 content (up to ${MAX_INLINE_BYTES / 1024 / 1024} MB). Overrides file_path.`,
      },
      content_encoding: { "x-operations": ["upload"], type: "string", enum: ["utf8", "base64"], description: "Encoding for inline content. Defaults to utf8." },
      content_type: { "x-operations": ["upload"], type: "string", description: "Object MIME type. Defaults to the incoming mime_type or application/octet-stream." },
      timeout_ms: { type: "number", description: `Operation timeout in milliseconds. Defaults to ${DEFAULT_TIMEOUT_MS}; maximum ${MAX_TIMEOUT_MS}.` },
    },
  },
  check: (parameters) => {
    const { credential, bucket, key, content, file_path, operation = "upload" } = parameters
    const problems: string[] = []
    if (!credential?.trim()) problems.push("parameters.credential is required")
    if (!bucket?.trim()) problems.push("parameters.bucket is required")
    if (operation === "upload" && file_path && content !== undefined) problems.push("Set either parameters.file_path or parameters.content, not both")
    if (operation !== "list" && typeof key === "string" && !key.startsWith("=") && !validKey(key)) {
      problems.push("parameters.key must contain 1 to 1024 UTF-8 bytes")
    }
    for (const [name, max] of [["timeout_ms", MAX_TIMEOUT_MS], ["limit", 1000], ["max_download_mb", MAX_DOWNLOAD_MB]] as const) {
      const value = parameters[name]
      if (typeof value === "number" && (!Number.isInteger(value) || value < 1 || value > max)) {
        problems.push(`parameters.${name} must be a whole number from 1 to ${max}`)
      }
    }
    return problems
  },
  execute: async ({ parameters, input, credentials, signal, trigger, container }) => {
    if (!credentials) throw new MedusaError(MedusaError.Types.NOT_ALLOWED, "s3_upload: credentials are not available here")
    if (!parameters.credential?.trim()) throw new MedusaError(MedusaError.Types.INVALID_DATA, "s3_upload: credential is required")
    if (!parameters.bucket?.trim()) throw new MedusaError(MedusaError.Types.INVALID_DATA, "s3_upload: bucket is required")

    const credential = await credentials.get(parameters.credential.trim())
    const connection = s3ClientConfig(credential)

    const incoming = input && typeof input === "object" ? input as Record<string, unknown> : {}
    const operation = parameters.operation ?? "upload"
    if (!OPERATIONS.includes(operation)) throw new MedusaError(MedusaError.Types.INVALID_DATA, "Unknown S3 operation")
    if (operation !== "upload") {
      return readObject(operation, parameters, incoming, connection, signal)
    }

    const hasContent = typeof parameters.content === "string"
    // An uploaded file is used when it is named, or when it is all there is: content and a path given here come first, and so does a
    // temporary file from an earlier node.
    const incomingFile = isUploadedFileOutput(incoming.file)
    const wantsUploaded = !hasContent && !parameters.file_path?.trim()
      && (parameters.file !== undefined && parameters.file !== "" || typeof incoming.file_path !== "string" && incomingFile)
    const uploaded = wantsUploaded ? pickUploadedFile("s3_upload", trigger, parameters.file ?? (incoming.file as { id: string })) : undefined
    const filePath = uploaded ? "" : parameters.file_path?.trim() || (typeof incoming.file_path === "string" ? incoming.file_path : "")
    if (!hasContent && !filePath && !uploaded) {
      throw new MedusaError(MedusaError.Types.INVALID_DATA, "s3_upload: provide content, an uploaded file, or connect a node that produces a temporary file")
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
    } else if (uploaded) {
      body = await readUpload(container, uploaded.id)
      sizeBytes = body.length
    } else {
      if (!isAbsolute(filePath)) throw new MedusaError(MedusaError.Types.INVALID_DATA, "s3_upload: file_path must be an absolute path to a managed temporary artifact")
      const backupRoot = await fs.realpath(BACKUP_DIRECTORY).catch(() => "")
      const actualPath = await fs.realpath(filePath).catch(() => "")
      if (!backupRoot || !actualPath || !isWithin(backupRoot, actualPath)) {
        throw new MedusaError(MedusaError.Types.NOT_ALLOWED, "s3_upload: file_path must point to a managed automation artifact")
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
      || uploaded?.filename
      || (uploadFilePath ? uploadFilePath.split(/[\\/]/).pop()! : "upload.bin")
    if (!validKey(filename)) {
      throw new MedusaError(MedusaError.Types.INVALID_DATA, "s3_upload: object key must contain 1 to 1024 UTF-8 bytes")
    }
    const objectKey = parameters.unique_key ? uniqueKey(filename) : filename
    if (!validKey(objectKey)) {
      throw new MedusaError(MedusaError.Types.INVALID_DATA, "s3_upload: object key with its unique suffix is longer than 1024 UTF-8 bytes")
    }
    const contentType = parameters.content_type?.trim()
      || (typeof incoming.mime_type === "string" ? incoming.mime_type : uploaded?.mime_type ?? "application/octet-stream")
    const timeoutMs = Math.min(Math.max(Math.trunc(Number(parameters.timeout_ms)) || DEFAULT_TIMEOUT_MS, 1), MAX_TIMEOUT_MS)
    const client = new S3Client(connection)
    const upload = new Upload({
      client,
      params: {
        Bucket: parameters.bucket.trim(),
        Key: objectKey,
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
    if (signal?.aborted) onAbort()
    signal?.addEventListener("abort", onAbort, { once: true })
    try {
      const result = await upload.done()
      if (timeoutFired) throw new MedusaError(MedusaError.Types.UNEXPECTED_STATE, `s3_upload: upload exceeded ${Math.ceil(timeoutMs / 1000)} seconds`)
      if (signal?.aborted) throw new MedusaError(MedusaError.Types.UNEXPECTED_STATE, "s3_upload: upload was canceled")
      if (uploadFilePath) await fs.rm(resolve(uploadFilePath, ".."), { recursive: true, force: true })
      // only after the bucket has it: a failed upload keeps the file for another try
      const removed = Boolean(uploaded && parameters.remove_after_upload) && await removeUpload(container, uploaded!.id).then(() => true, () => false)
      return {
        output: {
          bucket: parameters.bucket.trim(),
          key: objectKey,
          etag: result.ETag ?? null,
          version_id: result.VersionId ?? null,
          size_bytes: sizeBytes,
          region: connection.region,
          ...(uploaded ? { file: { ...uploaded, kept: !removed } } : {}),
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

/** What an Uploaded File node hands on as `file`. */
const isUploadedFileOutput = (value: unknown): value is { id: string; filename: string } =>
  Boolean(value) && typeof value === "object" && typeof (value as any).id === "string" && typeof (value as any).filename === "string"

/** `in/report.pdf` becomes `in/report-3f9a1c2b.pdf`; a dot in a folder name or at the start of the name is not an extension. */
export function uniqueKey(key: string, suffix = randomBytes(4).toString("hex")) {
  const slash = key.lastIndexOf("/")
  const dot = key.lastIndexOf(".")
  return dot > slash + 1 && dot < key.length - 1 ? `${key.slice(0, dot)}-${suffix}${key.slice(dot)}` : `${key}-${suffix}`
}

function validKey(key: string) {
  return Boolean(key.trim()) && Buffer.byteLength(key, "utf8") <= 1024
}

function wholeNumber(value: number | undefined, fallback: number, max: number, field: string) {
  if (value === undefined) return fallback
  if (!Number.isInteger(value) || value < 1 || value > max) {
    throw new MedusaError(MedusaError.Types.INVALID_DATA, `${field} must be a whole number from 1 to ${max}`)
  }
  return value
}

async function readObject(
  operation: Exclude<S3Parameters["operation"], "upload" | undefined>,
  parameters: S3Parameters,
  incoming: Record<string, unknown>,
  connection: ReturnType<typeof s3ClientConfig>,
  signal?: AbortSignal,
) {
  const bucket = parameters.bucket!.trim()
  const timeout = AbortSignal.timeout(wholeNumber(parameters.timeout_ms, DEFAULT_TIMEOUT_MS, MAX_TIMEOUT_MS, "timeout_ms"))
  const abortSignal = signal ? AbortSignal.any([signal, timeout]) : timeout
  const client = new S3Client(connection)
  try {
    if (operation === "list") {
      const page = await client.send(new ListObjectsV2Command({
        Bucket: bucket,
        Prefix: parameters.prefix,
        ContinuationToken: parameters.continuation_token,
        MaxKeys: wholeNumber(parameters.limit, 100, 1000, "limit"),
      }), { abortSignal })
      return { output: {
        bucket,
        objects: (page.Contents ?? []).map((object) => ({
          key: object.Key,
          size_bytes: object.Size ?? null,
          etag: object.ETag ?? null,
          last_modified: object.LastModified?.toISOString() ?? null,
          storage_class: object.StorageClass ?? null,
        })),
        truncated: page.IsTruncated ?? false,
        next_continuation_token: page.NextContinuationToken ?? null,
      } }
    }
    const key = parameters.key ?? (typeof incoming.key === "string" ? incoming.key : "")
    if (!validKey(key)) throw new MedusaError(MedusaError.Types.INVALID_DATA, "Set an object key or pass an incoming key")
    const request = { Bucket: bucket, Key: key }
    if (operation === "metadata") {
      const object = await client.send(new HeadObjectCommand(request), { abortSignal })
      return { output: { bucket, key, ...objectMetadata(object) } }
    }

    const maxMb = wholeNumber(parameters.max_download_mb, DEFAULT_DOWNLOAD_MB, MAX_DOWNLOAD_MB, "max_download_mb")
    const maxBytes = maxMb * 1024 * 1024
    const object = await client.send(new GetObjectCommand(request), { abortSignal })
    const body = object.Body
    if (!(body instanceof Readable)) throw new Error("S3 did not return a readable object body")
    let directory: string | undefined
    let size = 0
    const tooLarge = () => new MedusaError(MedusaError.Types.INVALID_DATA, `Object exceeds the ${maxMb} MiB download limit`)
    try {
      if ((object.ContentLength ?? 0) > maxBytes) throw tooLarge()
      directory = await createArtifactDirectory()
      const filePath = resolve(directory, "object")
      const countBytes = new Transform({
        transform(chunk: Buffer, _encoding, done) {
          size += chunk.length
          if (size > maxBytes) done(tooLarge())
          else done(null, chunk)
        },
      })
      await pipeline(body, countBytes, createWriteStream(filePath, { flags: "wx", mode: 0o600 }), { signal: abortSignal })
      return { output: {
        bucket, key, ...objectMetadata(object),
        file_path: filePath,
        filename: posix.basename(key) || "download",
        size_bytes: size,
      } }
    } catch (error) {
      if (directory) await fs.rm(directory, { recursive: true, force: true }).catch(() => undefined)
      throw error
    } finally {
      body.destroy()
    }
  } finally {
    client.destroy()
  }
}

function objectMetadata(object: {
  ContentLength?: number
  ContentType?: string
  ETag?: string
  LastModified?: Date
  VersionId?: string
  Metadata?: Record<string, string>
}) {
  return {
    size_bytes: object.ContentLength ?? null,
    mime_type: object.ContentType ?? null,
    etag: object.ETag ?? null,
    last_modified: object.LastModified?.toISOString() ?? null,
    version_id: object.VersionId ?? null,
    metadata: object.Metadata ?? {},
  }
}
