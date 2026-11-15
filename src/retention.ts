import { MedusaContainer } from "@medusajs/framework/types"
import AutomationModuleService from "./modules/automation/service"
import { AUTOMATION_MODULE } from "./types"

export const DEFAULT_RETENTION_DAYS = 30
const BATCH = 500
/** One pass deletes at most this many, so a huge backlog is cleared over a few nights. */
const MAX_PER_PASS = 50_000

/**
 * How many days finished runs are kept, from `AUTOMATIONS_RUN_RETENTION_DAYS`.
 * Unset means 30. `0` or `off` keeps them forever (returns null). A value that
 * is not a whole number of days falls back to the default.
 */
export function retentionDays(value: string | undefined = process.env.AUTOMATIONS_RUN_RETENTION_DAYS): number | null {
  const text = value?.trim().toLowerCase()
  if (!text) return DEFAULT_RETENTION_DAYS
  if (text === "off" || text === "0") return null
  const days = Number(text)
  return Number.isInteger(days) && days > 0 ? days : DEFAULT_RETENTION_DAYS
}

/**
 * Deletes finished runs (success or failed) that started more than `days` days
 * before `now`. Runs that are running or waiting are never deleted, however old.
 * Returns how many were deleted.
 */
export async function deleteOldRuns(
  container: MedusaContainer,
  days: number,
  now: Date = new Date(),
  batch: number = BATCH
): Promise<number> {
  const service: AutomationModuleService = container.resolve(AUTOMATION_MODULE)
  const cutoff = new Date(now.getTime() - days * 86_400_000)

  let deleted = 0
  let protectedRows = 0
  while (deleted < MAX_PER_PASS) {
    const old = await service.listAutomationRuns(
      { status: ["success", "failed", "canceled"], created_at: { $lt: cutoff }, resume_retry_at: null, start_pending: false },
      { select: ["id", "start_key"], take: batch, skip: protectedRows, order: { created_at: "ASC", id: "ASC" } }
    )
    if (!old.length) break
    // A parent's retries still need the child's idempotency record, even after
    // the child's normal retention period. Keep it until the parent finishes.
    const parentIds = [...new Set(old.flatMap((run) => run.start_key ? [run.start_key.split(":")[0]] : []))]
    const parents = parentIds.length
      ? await service.listAutomationRuns({ id: parentIds, status: ["running", "waiting"] }, { select: ["id"], take: null })
      : []
    const active = new Set(parents.map((run) => run.id))
    const removable = old.filter((run) => !run.start_key || !active.has(run.start_key.split(":")[0]))
    protectedRows += old.length - removable.length
    if (removable.length) await service.deleteAutomationRuns(removable.map((run) => run.id))
    deleted += removable.length
    if (old.length < batch) break
  }
  return deleted
}
