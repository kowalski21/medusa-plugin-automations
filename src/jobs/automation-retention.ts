import { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import type AutomationModuleService from "../modules/automation/service"
import { AUTOMATION_MODULE } from "../types"
import { deleteOldRuns, retentionDays } from "../retention"

/** Deletes finished runs older than the retention period (default 30 days; see the README). */
export default async function automationRetention(container: MedusaContainer) {
  await container.resolve<AutomationModuleService>(AUTOMATION_MODULE).purgeExpiredState()
  const days = retentionDays()
  if (days === null) return

  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  const deleted = await deleteOldRuns(container, days)
  if (deleted) {
    logger.info(`Automations: deleted ${deleted} run(s) older than ${days} days`)
  }
}

export const config = {
  name: "automation-retention",
  schedule: "17 3 * * *",
}
