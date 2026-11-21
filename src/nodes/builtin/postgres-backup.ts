import { spawn } from "node:child_process"
import { createWriteStream, promises as fs } from "node:fs"
import { tmpdir } from "node:os"
import { basename, join, resolve } from "node:path"
import { randomUUID } from "node:crypto"
import { finished } from "node:stream/promises"
import { ContainerRegistrationKeys, MedusaError } from "@medusajs/framework/utils"
import type { NodeDefinition } from "../registry"

type BackupParameters = {
  pg_dump_path?: string
  timeout_ms?: number
  max_size_mb?: number
}

const BACKUP_DIRECTORY = join(tmpdir(), "medusa-automation-backups")
const DEFAULT_TIMEOUT_MS = 300_000
const MAX_TIMEOUT_MS = 3_600_000
const DEFAULT_MAX_SIZE_MB = 10_240
const MAX_SIZE_MB = 102_400
const MAX_STDERR_LENGTH = 8_000

type DatabaseConnection = {
  projectConfig?: {
    databaseUrl?: string
    databaseDriverOptions?: { ssl?: boolean | Record<string, unknown> }
  }
}

function pgDumpEnvironment(databaseUrl: string, projectConfig: DatabaseConnection["projectConfig"]) {
  let url: URL
  try {
    url = new URL(databaseUrl)
  } catch {
    throw new MedusaError(MedusaError.Types.INVALID_DATA, "postgres_backup: Medusa databaseUrl must be a PostgreSQL connection URL")
  }
  if (url.protocol !== "postgres:" && url.protocol !== "postgresql:") {
    throw new MedusaError(MedusaError.Types.INVALID_DATA, "postgres_backup: only PostgreSQL connection URLs can be backed up")
  }

  const env: NodeJS.ProcessEnv = {
    ...process.env,
    PGHOST: decodeURIComponent(url.hostname),
    PGPORT: url.port || "5432",
    PGDATABASE: decodeURIComponent(url.pathname.replace(/^\//, "")),
    PGUSER: decodeURIComponent(url.username),
  }
  const password = decodeURIComponent(url.password)
  if (password) env.PGPASSWORD = password

  const sslMode = url.searchParams.get("sslmode") ?? url.searchParams.get("ssl_mode")
  if (sslMode) env.PGSSLMODE = sslMode
  else if (projectConfig?.databaseDriverOptions?.ssl === false) env.PGSSLMODE = "disable"
  else if (projectConfig?.databaseDriverOptions?.ssl) env.PGSSLMODE = "require"

  return env
}

async function removeExpiredBackups() {
  await fs.mkdir(BACKUP_DIRECTORY, { recursive: true, mode: 0o700 })
  const expireBefore = Date.now() - 24 * 60 * 60 * 1000
  for (const entry of await fs.readdir(BACKUP_DIRECTORY, { withFileTypes: true })) {
    if (!entry.isDirectory() || !entry.name.startsWith("backup-")) continue
    const path = join(BACKUP_DIRECTORY, entry.name)
    try {
      const info = await fs.stat(path)
      if (info.mtimeMs < expireBefore) await fs.rm(path, { recursive: true, force: true })
    } catch {
      // A concurrently uploaded backup may already have been removed.
    }
  }
}

function dumpDatabase(args: {
  executable: string
  env: NodeJS.ProcessEnv
  filePath: string
  timeoutMs: number
  maxBytes: number
}) {
  const { executable, env, filePath, timeoutMs, maxBytes } = args
  return new Promise<number>((resolvePromise, reject) => {
    const child = spawn(executable, ["--format=custom", "--no-owner", "--no-privileges"], {
      env,
      stdio: ["ignore", "pipe", "pipe"],
    })
    const output = createWriteStream(filePath, { flags: "wx", mode: 0o600 })
    let stderr = ""
    let bytes = 0
    let exceeded = false
    let timedOut = false
    let settled = false
    const timer = setTimeout(() => {
      timedOut = true
      child.kill("SIGTERM")
    }, timeoutMs)
    timer.unref?.()

    const fail = (error: Error) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      output.destroy()
      void fs.rm(filePath, { force: true })
      reject(error)
    }

    child.stderr.setEncoding("utf8")
    child.stderr.on("data", (chunk: string) => {
      if (stderr.length < MAX_STDERR_LENGTH) stderr += chunk.slice(0, MAX_STDERR_LENGTH - stderr.length)
    })
    child.stdout.on("data", (chunk: Buffer) => {
      bytes += chunk.length
      if (bytes > maxBytes && !exceeded) {
        exceeded = true
        child.kill("SIGTERM")
      }
    })
    child.stdout.pipe(output)
    child.on("error", (error) => fail(new Error(`postgres_backup: could not start ${basename(executable)}: ${error.message}`)))
    output.on("error", (error) => fail(new Error(`postgres_backup: could not write the backup file: ${error.message}`)))
    child.on("close", async (code, signal) => {
      clearTimeout(timer)
      if (settled) return
      try {
        if (!output.destroyed) output.end()
        await finished(output)
      } catch (error) {
        fail(error as Error)
        return
      }
      if (exceeded) {
        fail(new Error(`postgres_backup: dump exceeded the ${Math.round(maxBytes / 1024 / 1024)} MB size limit`))
      } else if (timedOut) {
        fail(new Error(`postgres_backup: pg_dump exceeded the ${Math.round(timeoutMs / 1000)} second timeout`))
      } else if (code !== 0) {
        fail(new Error(`postgres_backup: pg_dump exited with ${signal ?? `code ${code}`}${stderr.trim() ? `: ${stderr.trim()}` : ""}`))
      } else if (bytes === 0) {
        fail(new Error("postgres_backup: pg_dump produced an empty backup"))
      } else {
        settled = true
        resolvePromise(bytes)
      }
    })
  })
}

export const postgresBackupNode: NodeDefinition<BackupParameters> = {
  type: "postgres_backup",
  label: "PostgreSQL backup",
  description: "Creates a PostgreSQL custom-format dump on the local temporary disk for the next file node.",
  simpleOnly: true,
  parameters: {
    type: "object",
    properties: {
      pg_dump_path: {
        type: "string",
        description: "pg_dump executable or absolute path. Defaults to pg_dump from PATH.",
      },
      timeout_ms: {
        type: "number",
        description: `Timeout in milliseconds. Defaults to ${DEFAULT_TIMEOUT_MS}; maximum ${MAX_TIMEOUT_MS}.`,
      },
      max_size_mb: {
        type: "number",
        description: `Maximum dump size in MB. Defaults to ${DEFAULT_MAX_SIZE_MB}; maximum ${MAX_SIZE_MB}.`,
      },
    },
  },
  check: ({ timeout_ms, max_size_mb }) => {
    const problems: string[] = []
    if (typeof timeout_ms === "number" && (!Number.isInteger(timeout_ms) || timeout_ms < 1 || timeout_ms > MAX_TIMEOUT_MS)) {
      problems.push(`parameters.timeout_ms must be a whole number from 1 to ${MAX_TIMEOUT_MS}`)
    }
    if (typeof max_size_mb === "number" && (!Number.isInteger(max_size_mb) || max_size_mb < 1 || max_size_mb > MAX_SIZE_MB)) {
      problems.push(`parameters.max_size_mb must be a whole number from 1 to ${MAX_SIZE_MB}`)
    }
    return problems
  },
  execute: async ({ parameters, container, run_id }) => {
    const config = container.resolve(ContainerRegistrationKeys.CONFIG_MODULE) as DatabaseConnection
    const databaseUrl = config.projectConfig?.databaseUrl
    if (!databaseUrl) {
      throw new MedusaError(MedusaError.Types.INVALID_DATA, "postgres_backup: Medusa projectConfig.databaseUrl is not configured")
    }

    const timeoutMs = Math.min(Math.max(Math.trunc(Number(parameters.timeout_ms)) || DEFAULT_TIMEOUT_MS, 1), MAX_TIMEOUT_MS)
    const maxSizeMb = Math.min(Math.max(Math.trunc(Number(parameters.max_size_mb)) || DEFAULT_MAX_SIZE_MB, 1), MAX_SIZE_MB)
    const maxBytes = maxSizeMb * 1024 * 1024
    await removeExpiredBackups()

    const directory = await fs.mkdtemp(join(BACKUP_DIRECTORY, "backup-"))
    const filePath = resolve(directory, "database.dump")
    const filename = `postgres-backup-${new Date().toISOString().replace(/[:.]/g, "-")}.dump`
    const bytes = await dumpDatabase({
      executable: parameters.pg_dump_path?.trim() || "pg_dump",
      env: pgDumpEnvironment(databaseUrl, config.projectConfig),
      filePath,
      timeoutMs,
      maxBytes,
    })

    return {
      output: {
        file_path: filePath,
        filename,
        mime_type: "application/vnd.postgresql.dump",
        size_bytes: bytes,
        format: "postgresql-custom",
        run_id: run_id ?? null,
      },
      logs: [`PostgreSQL dump created (${Math.ceil(bytes / 1024)} KB)`],
    }
  },
}

export const postgresBackupTempDirectory = BACKUP_DIRECTORY
