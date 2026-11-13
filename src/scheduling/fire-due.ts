import { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import { startAutomationRun } from "../durable"
import AutomationModuleService from "../modules/automation/service"
import { AUTOMATION_MODULE } from "../types"
import { nextCronRun } from "./cron"

/** A tick missed by longer than this (the server was down) is skipped, not run late. */
const graceMinutes = () => Number(process.env.AUTOMATIONS_CRON_GRACE_MINUTES) || 60

const LOCK_KEY = "automations-cron"

/**
 * Starts every active cron automation whose time has come. The next time is
 * saved before the run starts, so a slow or failing run never fires twice.
 * A schedule that fell more than the grace period behind skips to its next
 * future time instead of running late. Returns the number of runs started.
 */
export async function fireDueCrons(
  container: MedusaContainer,
  now: Date = new Date()
): Promise<number> {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  const service: AutomationModuleService = container.resolve(AUTOMATION_MODULE)

  // With several servers, only one checks at a time.
  let locking: any
  try {
    locking = container.resolve(Modules.LOCKING)
    await locking.acquire(LOCK_KEY, { expire: 55, ownerId: "cron" })
  } catch (error) {
    if (locking) return 0
    // no locking module registered: carry on single-server
  }

  try {
    const due = await service.listAutomations(
      {
        is_active: true,
        trigger_type: "cron",
        next_run_at: { $lte: now },
      },
      { take: 500 }
    )

    const starts: Promise<boolean>[] = []

    for (const automation of due) {
      const scheduledFor = automation.next_run_at as Date
      const following = automation.trigger_cron
        ? nextCronRun(automation.trigger_cron, automation.trigger_timezone, now)
        : null

      await service.updateAutomations({ id: automation.id, next_run_at: following })

      const lateBy = now.getTime() - new Date(scheduledFor).getTime()
      if (lateBy > graceMinutes() * 60_000) {
        logger.warn(
          `Automation ${automation.id} skipped its ${new Date(scheduledFor).toISOString()} run: the server was not checking schedules at the time`
        )
        continue
      }

      starts.push(
        startAutomationRun({
          container,
          automationId: automation.id,
          trigger: {
            type: "cron",
            data: {
              scheduled_for: new Date(scheduledFor).toISOString(),
              cron: automation.trigger_cron,
              timezone: automation.trigger_timezone ?? "UTC",
            },
          },
        }).then(
          () => true,
          (error) => {
            logger.error(
              `Automation ${automation.id} could not be started by its schedule: ${(error as Error).message}`
            )
            return false
          }
        )
      )
    }

    const results = await Promise.all(starts)
    return results.filter(Boolean).length
  } finally {
    if (locking) await locking.release(LOCK_KEY, { ownerId: "cron" }).catch(() => {})
  }
}
