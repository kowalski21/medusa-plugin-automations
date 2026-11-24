/** The limits the upload endpoint enforces, so the editor can say so before anything is sent. */
export const UPLOAD_MAX_FILES = 10
export const UPLOAD_MAX_FILE_BYTES = 10 * 1024 * 1024
export const UPLOAD_MAX_TOTAL_BYTES = 50 * 1024 * 1024

type Chosen = { name: string; size: number; lastModified?: number }

/** The same file chosen twice is one file. */
const keyOf = (file: Chosen) => `${file.name}\u0000${file.size}\u0000${file.lastModified ?? 0}`

/** What was already chosen, then the new files that are not among them, up to the most that can be sent. */
export function addFiles<T extends Chosen>(current: T[], added: T[], max = UPLOAD_MAX_FILES): { files: T[]; dropped: number } {
  const seen = new Set(current.map(keyOf))
  const fresh = added.filter((file) => (seen.has(keyOf(file)) ? false : (seen.add(keyOf(file)), true)))
  const files = [...current, ...fresh].slice(0, max)
  return { files, dropped: current.length + fresh.length - files.length }
}

/** Why these files cannot be sent, or null when they can. */
export function uploadProblem(files: Chosen[]): string | null {
  const big = files.find((file) => file.size > UPLOAD_MAX_FILE_BYTES)
  if (big) return `${big.name} is larger than ${UPLOAD_MAX_FILE_BYTES / 1024 / 1024} MB`
  if (files.reduce((sum, file) => sum + file.size, 0) > UPLOAD_MAX_TOTAL_BYTES) return `The files are larger than ${UPLOAD_MAX_TOTAL_BYTES / 1024 / 1024} MB together`
  return null
}

export function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${Math.ceil(bytes / 1024)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

/** The extension in capitals for a badge, such as CSV, or an empty string. */
export function extensionOf(name: string): string {
  const dot = name.lastIndexOf(".")
  return dot > 0 && dot < name.length - 1 ? name.slice(dot + 1, dot + 6).toUpperCase() : ""
}

export const isImage = (file: { type: string }) => /^image\/(png|jpe?g|gif|webp|avif|bmp)$/i.test(file.type)
