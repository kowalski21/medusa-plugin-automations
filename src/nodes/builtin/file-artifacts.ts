import { promises as fs } from "node:fs"
import { tmpdir } from "node:os"
import { MedusaError } from "@medusajs/framework/utils"
import { isAbsolute, join, relative, sep } from "node:path"

// Keep the existing directory so uploads can still consume files from earlier runs.
export const BACKUP_DIRECTORY = join(tmpdir(), "medusa-automation-backups")

export async function createArtifactDirectory() {
  await fs.mkdir(BACKUP_DIRECTORY, { recursive: true, mode: 0o700 })
  const expireBefore = Date.now() - 24 * 60 * 60 * 1000
  for (const entry of await fs.readdir(BACKUP_DIRECTORY, { withFileTypes: true })) {
    if (!entry.isDirectory() || !entry.name.startsWith("backup-")) continue
    const path = join(BACKUP_DIRECTORY, entry.name)
    try {
      const info = await fs.stat(path)
      if (info.mtimeMs < expireBefore) await fs.rm(path, { recursive: true, force: true })
    } catch {
      // An upload or another cleanup may have removed this directory.
    }
  }
  return fs.mkdtemp(join(BACKUP_DIRECTORY, "backup-"))
}


export async function resolveArtifactFile(path: string) {
  if (!isAbsolute(path)) throw new MedusaError(MedusaError.Types.INVALID_DATA, "Use an absolute path to a managed automation file")
  const root = await fs.realpath(BACKUP_DIRECTORY).catch(() => undefined)
  const file = await fs.realpath(path).catch(() => undefined)
  if (!root || !file) throw new MedusaError(MedusaError.Types.NOT_FOUND, "The temporary file is unavailable")
  const parts = relative(root, file).split(sep)
  if (parts.length !== 2 || !parts[0].startsWith("backup-")) {
    throw new MedusaError(MedusaError.Types.NOT_ALLOWED, "The file must be inside a managed automation artifact directory")
  }
  return file
}
