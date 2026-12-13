import type { AutomationGraph } from "../../types"
import { assertCaller, checkValue } from "../../automation-contract"
import { Context } from "@medusajs/framework/types"
import { InjectTransactionManager, MedusaContext, MedusaError, MedusaService } from "@medusajs/framework/utils"
import Automation from "./models/automation"
import AutomationCredential from "./models/automation-credential"
import AutomationLoop from "./models/automation-loop"
import AutomationState from "./models/automation-state"
import AutomationRun from "./models/automation-run"
import AutomationVersion from "./models/automation-version"
import AutomationWorkflowOverride from "./models/workflow-override"
import { stopOverrideRefresh } from "../../discovery/overrides"
import { stopSync } from "../../durable/sync"
import { triggersOf, type EventTrigger } from "../../triggers"

const EVENT_TRIGGER_CACHE_TTL_MS = 15_000
const MAX_EVENT_RUNS_PER_MINUTE = 60

class AutomationModuleService extends MedusaService({
  Automation,
  AutomationCredential,
  AutomationState,
  AutomationRun,
  AutomationLoop,
  AutomationVersion,
  AutomationWorkflowOverride,
}) {
  /** All state transitions use a database row lock, shared across every worker. */
  @InjectTransactionManager()
  async mutateRun<T>(
    id: string,
    mutate: (run: any, context: Context<any>) => Promise<{ patch?: Record<string, any>; value: T }> | { patch?: Record<string, any>; value: T },
    @MedusaContext() context: Context<any> = {}
  ): Promise<T> {
    const [run] = await context.transactionManager.execute(
      'select * from automation_run where id = ? and deleted_at is null for update', [id]
    )
    if (!run) throw new MedusaError(MedusaError.Types.NOT_FOUND, `Run ${id} not found`)
    const { patch, value } = await mutate(run, context)
    if (patch) await this.updateAutomationRuns({ id, ...patch }, context)
    return value
  }

  @InjectTransactionManager()
  async mutateLoop<T>(
    id: string,
    mutate: (loop: any, context: Context<any>) => Promise<{ patch?: Record<string, any>; value: T }> | { patch?: Record<string, any>; value: T },
    @MedusaContext() context: Context<any> = {}
  ): Promise<T> {
    const [loop] = await context.transactionManager.execute('select id, parent_run_id, node_id, step_id, batch_size, total, cursor, active_child_id, status, next_check_at from automation_loop where id = ? for update', [id])
    if (!loop) throw new MedusaError(MedusaError.Types.NOT_FOUND, `Loop ${id} not found`)
    const { patch, value } = await mutate(loop, context)
    if (patch) await this.updateAutomationLoops({ id, ...patch }, context)
    return value
  }

  @InjectTransactionManager()
  async withAutomationLock<T>(
    id: string,
    work: (automation: any, context: Context<any>) => Promise<T>,
    @MedusaContext() context: Context<any> = {}
  ): Promise<T> {
    const [automation] = await context.transactionManager.execute(
      'select * from automation where id = ? and deleted_at is null for update', [id]
    )
    if (!automation) throw new MedusaError(MedusaError.Types.NOT_FOUND, `Automation ${id} not found`)
    return work(automation, context)
  }

  @InjectTransactionManager()
  async purgeExpiredState(@MedusaContext() context: Context<any> = {}) {
    await context.transactionManager.execute("delete from automation_state where expires_at <= now()")
  }

  async reserveVersion(id: string, graph: Record<string, unknown>): Promise<number> {
    return this.withAutomationLock(id, async (automation, context) => {
      const [last] = await this.listAutomationVersions({ automation_id: id }, { order: { version: "DESC" }, take: 1, withDeleted: true }, context)
      const version = Math.max(automation.version, last?.version ?? 0) + 1
      await this.createAutomationVersions({ automation_id: id, version, graph }, context)
      return version
    })
  }

  async updateAutomationIfUnchanged(id: string, expectedUpdatedAt: Date, patch: Record<string, any>, expectedVersion: number) {
    return this.withAutomationLock(id, async (automation, context) => {
      if (automation.version !== expectedVersion || new Date(automation.updated_at).getTime() !== new Date(expectedUpdatedAt).getTime()) {
        throw new MedusaError(MedusaError.Types.NOT_ALLOWED, "The automation changed while saving. Reload it and try again")
      }
      return this.updateAutomations({ id, ...patch }, context)
    })
  }

  async deleteIdleAutomation(id: string): Promise<void> {
    await this.withAutomationLock(id, async (_, context) => {
      const active = await this.listAutomationRuns(
        { automation_id: id, status: ["running", "waiting"] }, { take: 1 }, context
      )
      const pending = await this.listAutomationRuns(
        { automation_id: id, $or: [{ resume_retry_at: { $ne: null } }, { start_pending: true }] }, { take: 1 }, context
      )
      if (active.length || pending.length) throw new MedusaError(MedusaError.Types.NOT_ALLOWED, "Cancel or finish this automation's active runs before deleting it")
      await context.transactionManager.execute("delete from automation_state where automation_id = ?", [id])
      await this.softDeleteAutomations([id], {}, context)
    })
  }

  async prepareRun(id: string, trigger: any, startKey?: string, resumeFromRunId?: string, requestedVersion?: number) {
    return this.withAutomationLock(id, async (automation, context) => {
      if (startKey) {
        const [existing] = await this.listAutomationRuns({ start_key: startKey }, { take: 1 }, context)
        if (existing) return existing
      }
      // A run is reserved against the graph version it started on, so that version has to be stored. An automation made before
      // versions were kept has none: its current graph is that version, so it is saved now.
      const version = requestedVersion ?? automation.version
      if(!Number.isInteger(version)||version<1||version>automation.version)throw new Error("Invalid automation version")
      const [snapshot] = await this.listAutomationVersions({ automation_id: id, version }, { take: 1 }, context)
      if (!snapshot && version!==automation.version)throw new Error("Pinned automation version is unavailable")
      if(trigger.type==="automation"){
        assertCaller(automation.graph,trigger.parent?.automation_id)
        checkValue((snapshot?.graph ?? automation.graph) as AutomationGraph,"input",trigger.data)
      }
      if (!snapshot) await this.createAutomationVersions({ automation_id: id, version, graph: automation.graph }, context)
      return this.createAutomationRuns({
        automation_id: id, status: "running", execution_mode: automation.execution_mode,
        version, trigger, node_runs: { items: [] },
        start_key: startKey ?? null, start_pending: true, start_retry_at: new Date(),
        resume_from_run_id: resumeFromRunId ?? null,
      }, context)
    })
  }

  // Loaders run before Medusa constructs the public module service. Configure a
  // callback rather than mutating the hooks of the loader's internal service instance.
  static startRuntime?: (service: AutomationModuleService) => Promise<void>

  __hooks = {
    onApplicationStart: async () => { await AutomationModuleService.startRuntime?.(this) },
    onApplicationShutdown: async () => {
      stopOverrideRefresh()
      await stopSync()
    },
  }

  private eventRuns_ = new Map<string, number[]>()

  private eventTriggers_?: {
    expiresAt: number
    byEvent: Map<string, { automation_id: string; trigger: EventTrigger }[]>
  }

  /**
   * The event triggers of the active automations that listen for `eventName`,
   * in the order they are configured.
   *
   * The wildcard subscriber calls this for every event the application
   * emits, so the lookup table is cached briefly. A newly activated
   * automation can therefore take up to 15 seconds to start reacting.
   */
  async listEventTriggers(eventName: string): Promise<{ automation_id: string; trigger: EventTrigger }[]> {
    const now = Date.now()

    if (!this.eventTriggers_ || this.eventTriggers_.expiresAt <= now) {
      const automations = await this.listAutomations(
        { is_active: true },
        { select: ["id", "triggers", "trigger_type", "trigger_event"], take: null }
      )

      const byEvent = new Map<string, { automation_id: string; trigger: EventTrigger }[]>()
      for (const automation of automations) {
        for (const trigger of triggersOf(automation as any)) {
          if (trigger.type !== "event" || !trigger.event) continue
          const entries = byEvent.get(trigger.event) ?? []
          entries.push({ automation_id: automation.id, trigger })
          byEvent.set(trigger.event, entries)
        }
      }

      this.eventTriggers_ = { expiresAt: now + EVENT_TRIGGER_CACHE_TTL_MS, byEvent }
    }

    return this.eventTriggers_.byEvent.get(eventName) ?? []
  }

  /** Ids of the active automations triggered by `eventName`. */
  async listAutomationIdsForEvent(eventName: string): Promise<string[]> {
    return [...new Set((await this.listEventTriggers(eventName)).map((e) => e.automation_id))]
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
