import type { SubscriberArgs, SubscriberConfig } from "@medusajs/framework"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import AutomationModuleService from "../modules/automation/service"
import { AUTOMATION_MODULE } from "../types"
import { startAutomationRun } from "../durable"
import { resumeEventWaits } from "../durable/resume"
import { eventFilterVerdict } from "../triggers-runtime"

/**
 * Receives every event the application emits and starts the active
 * automations whose trigger is that event.
 */
export default async function automationEventTrigger({
  event,
  container,
}: SubscriberArgs<unknown>) {
  const service: AutomationModuleService = container.resolve(AUTOMATION_MODULE)
  await resumeEventWaits(container, event.name, event.data)
  const entries = await service.listEventTriggers(event.name)

  if (!entries.length) {
    return
  }

  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)

  // an automation starts once per event, on the first of its triggers that matches
  const started = new Set<string>()

  for (const { automation_id: automationId, trigger } of entries) {
    if (started.has(automationId)) continue

    if (trigger.filter?.trim()) {
      const verdict = eventFilterVerdict(trigger.filter, { name: event.name, data: event.data, automationId })
      if (verdict.error) {
        logger.warn(
          `Automation ${automationId} was not started for event ${event.name}: its event filter failed (${verdict.error})`
        )
      }
      if (!verdict.pass) continue
    }
    started.add(automationId)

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
        trigger: { type: "event", name: event.name, data: event.data, trigger_id: trigger.id },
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
