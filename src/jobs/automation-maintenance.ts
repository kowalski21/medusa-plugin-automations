import { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { reapStuckRuns, resumeDueWaits } from "../durable/maintenance"

const STUCK_MINUTES = Number(process.env.AUTOMATIONS_STUCK_MINUTES) || 60

/** Resumes finished waits and closes durable runs that stopped progressing. */
export default async function automationMaintenance(container: MedusaContainer) {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)

  const resumed = await resumeDueWaits(container)
  const reaped = await reapStuckRuns(container, {
    olderThanMs: STUCK_MINUTES * 60_000,
  })

  if (resumed || reaped) {
    logger.info(`Automations: resumed ${resumed} wait(s), closed ${reaped} stuck run(s)`)
  }
}

export const config = {
  name: "automation-maintenance",
  schedule: "* * * * *",
}
