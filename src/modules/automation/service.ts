import { MedusaService } from "@medusajs/framework/utils"
import Automation from "./models/automation"
import AutomationRun from "./models/automation-run"
import AutomationVersion from "./models/automation-version"
import AutomationWorkflowOverride from "./models/workflow-override"
import { stopOverrideRefresh } from "../../discovery/overrides"
import { stopSync } from "../../durable/sync"

const EVENT_TRIGGER_CACHE_TTL_MS = 15_000
const MAX_EVENT_RUNS_PER_MINUTE = 60

class AutomationModuleService extends MedusaService({
  Automation,
  AutomationRun,
  AutomationVersion,
  AutomationWorkflowOverride,
}) {
  __hooks = {
    onApplicationShutdown: async () => {
      stopOverrideRefresh()
      await stopSync()
    },
  }

  private eventRuns_ = new Map<string, number[]>()

  private eventTriggers_?: {
    expiresAt: number
    byEvent: Map<string, string[]>
  }

  /**
   * Ids of the active automations triggered by `eventName`.
   *
   * The wildcard subscriber calls this for every event the application
   * emits, so the lookup table is cached briefly. A newly activated
   * automation can therefore take up to 15 seconds to start reacting.
   */
  async listAutomationIdsForEvent(eventName: string): Promise<string[]> {
    const now = Date.now()

    if (!this.eventTriggers_ || this.eventTriggers_.expiresAt <= now) {
      const automations = await this.listAutomations(
        { is_active: true, trigger_type: "event" },
        { select: ["id", "trigger_event"], take: null }
      )

      const byEvent = new Map<string, string[]>()
      for (const automation of automations) {
        if (!automation.trigger_event) {
          continue
        }
        const ids = byEvent.get(automation.trigger_event) ?? []
        ids.push(automation.id)
        byEvent.set(automation.trigger_event, ids)
      }

      this.eventTriggers_ = {
        expiresAt: now + EVENT_TRIGGER_CACHE_TTL_MS,
        byEvent,
      }
    }

    return this.eventTriggers_.byEvent.get(eventName) ?? []
  }

  /**
   * Returns false once an automation has been started by events more than
   * `maxPerMinute` times in the last minute, counted in this process.
   *
   * This is the brake for feedback loops: an automation whose nodes cause
   * the event that triggers it would otherwise restart itself forever.
   */
  allowEventRun(automationId: string, maxPerMinute = MAX_EVENT_RUNS_PER_MINUTE): boolean {
    const now = Date.now()
    const recent = (this.eventRuns_.get(automationId) ?? []).filter(
      (startedAt) => now - startedAt < 60_000
    )

    if (recent.length >= maxPerMinute) {
      this.eventRuns_.set(automationId, recent)
      return false
    }

    recent.push(now)
    this.eventRuns_.set(automationId, recent)
    return true
  }

  /** Drops the cached event lookup table in this process. */
  clearEventTriggerCache(): void {
    this.eventTriggers_ = undefined
  }
}

export default AutomationModuleService
