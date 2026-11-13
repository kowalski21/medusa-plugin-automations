import { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import { startAutomationRun } from "../durable"
import AutomationModuleService from "../modules/automation/service"
import { AUTOMATION_MODULE } from "../types"
import { TriggerConfig, triggersOf } from "../triggers"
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
      // each cron trigger has its own time; the automation's is the earliest of them
      const triggers = triggersOf(automation as any)
      const updated: TriggerConfig[] = []
      const starting: (() => Promise<boolean>)[] = []
      let earliest: Date | null = null

      for (const trigger of triggers) {
        if (trigger.type !== "cron" || !trigger.next_run_at || new Date(trigger.next_run_at) > now) {
          if (trigger.type === "cron" && trigger.next_run_at) {
            const at = new Date(trigger.next_run_at)
            if (!earliest || at < earliest) earliest = at
          }
          updated.push(trigger)
          continue
        }

        const scheduledFor = new Date(trigger.next_run_at)
        const following = nextCronRun(trigger.cron, trigger.timezone, now)
        if (following && (!earliest || following < earliest)) earliest = following
        updated.push({ ...trigger, next_run_at: following ? following.toISOString() : null })

        const lateBy = now.getTime() - scheduledFor.getTime()
        if (lateBy > graceMinutes() * 60_000) {
          logger.warn(
            `Automation ${automation.id} skipped its ${scheduledFor.toISOString()} run: the server was not checking schedules at the time`
          )
          continue
        }

        starting.push(() =>
          startAutomationRun({
            container,
            automationId: automation.id,
            trigger: {
              type: "cron",
              trigger_id: trigger.id,
              data: {
                scheduled_for: scheduledFor.toISOString(),
                cron: trigger.cron,
                timezone: trigger.timezone ?? "UTC",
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

      // saved before the runs get going, so a slow or failing run never fires twice
      await service.updateAutomations({
        id: automation.id,
        triggers: updated as unknown as Record<string, unknown>,
        next_run_at: earliest,
      })
      for (const start of starting) starts.push(start())
    }

    const results = await Promise.all(starts)
    return results.filter(Boolean).length
  } finally {
    if (locking) await locking.release(LOCK_KEY, { ownerId: "cron" }).catch(() => {})
  }
}
