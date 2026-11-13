import type { SubscriberArgs, SubscriberConfig } from "@medusajs/framework"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import AutomationModuleService from "../modules/automation/service"
import { AUTOMATION_MODULE } from "../types"
import { startAutomationRun } from "../durable"

/**
 * Receives every event the application emits and starts the active
 * automations whose trigger is that event.
 */
export default async function automationEventTrigger({
  event,
  container,
}: SubscriberArgs<unknown>) {
  const service: AutomationModuleService = container.resolve(AUTOMATION_MODULE)
  const automationIds = await service.listAutomationIdsForEvent(event.name)

  if (!automationIds.length) {
    return
  }

  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)

  for (const automationId of automationIds) {
    if (!service.allowEventRun(automationId)) {
      logger.warn(
        `Automation ${automationId} was not started for event ${event.name}: it has hit its limit of event-triggered runs per minute`
      )
      continue
    }

    try {
      await startAutomationRun({
        container,
        automationId,
        trigger: { type: "event", name: event.name, data: event.data },
      })
    } catch (error) {
      logger.error(
        `Automation ${automationId} could not be started for event ${event.name}: ${
          (error as Error).message
        }`
      )
    }
  }
}

export const config: SubscriberConfig = {
  event: "*",
  context: { subscriberId: "automation-event-trigger" },
}
