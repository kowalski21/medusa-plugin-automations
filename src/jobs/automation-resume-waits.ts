import { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { advanceDueLoops } from "../durable/loops"
import { dispatchPendingRuns } from "../durable/dispatch"
import { resumeDueWaits } from "../durable/maintenance"

/** Resume due durable waits promptly without running the slower maintenance work as often. */
export default async function automationResumeWaits(container: MedusaContainer) {
  await advanceDueLoops(container)
  await dispatchPendingRuns(container)
  const resumed = await resumeDueWaits(container)
  if (resumed) {
    const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
    logger.info(`Automations: resumed ${resumed} wait(s)`)
  }
}

export const config = {
  name: "automation-resume-waits",
  schedule: { interval: 10_000, concurrency: "forbid" as const },
}
