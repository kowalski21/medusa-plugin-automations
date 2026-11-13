import { MedusaContainer } from "@medusajs/framework/types"
import { Modules } from "@medusajs/framework/utils"
import AutomationModuleService from "../modules/automation/service"
import {
  AUTOMATION_MODULE,
  AutomationRunStatus,
  AutomationTrigger,
} from "../types"
import { notifyRunFailed } from "../failure-handler"
import { runAutomationWorkflow } from "../workflows/run-automation"
import { DurableRunInput } from "./compile"
import { ensureVersionCompiled } from "./registry"

export type StartedRun = {
  run_id: string
  status: AutomationRunStatus
  error?: string
}

/**
 * Starts an automation in whichever mode it is configured for. Durable runs
 * may still be running (retrying, waiting) when this returns.
 */
export async function startAutomationRun(args: {
  container: MedusaContainer
  automationId: string
  trigger: AutomationTrigger
  /** Retry this failed run from the node that failed (simple mode only). */
  resumeFromRunId?: string
}): Promise<StartedRun> {
  const { container, automationId, trigger, resumeFromRunId } = args
  const service: AutomationModuleService = container.resolve(AUTOMATION_MODULE)
  const automation = await service.retrieveAutomation(automationId)

  if (automation.execution_mode !== "durable") {
    const { result } = await runAutomationWorkflow(container).run({
      input: { automation_id: automation.id, trigger, resume_from_run_id: resumeFromRunId },
    })
    return result
  }

  // Compile first: if this version cannot run here, no run is created.
  const workflowId = await ensureVersionCompiled(
    service,
    automation.id,
    automation.version
  )

  const startedAt = new Date()
  const run = await service.createAutomationRuns({
    automation_id: automation.id,
    status: "running",
    execution_mode: "durable",
    version: automation.version,
    trigger: trigger as unknown as Record<string, unknown>,
    node_runs: { items: [] },
  })

  // The run id doubles as the workflow transaction id.
  await service.updateAutomationRuns({ id: run.id, transaction_id: run.id })

  const input: DurableRunInput = {
    run_id: run.id,
    automation_id: automation.id,
    version: automation.version,
    started_at: startedAt.toISOString(),
    trigger,
  }

  try {
    await container.resolve(Modules.WORKFLOW_ENGINE).run(workflowId, {
      input: input as any,
      transactionId: run.id,
      throwOnError: false,
    })
  } catch (error) {
    await service.updateAutomationRuns({
      id: run.id,
      status: "failed",
      error: (error as Error).message,
      finished_at: new Date(),
    })
    await notifyRunFailed(container, run.id)
  }

  const finished = await service.retrieveAutomationRun(run.id)
  return {
    run_id: finished.id,
    status: finished.status as AutomationRunStatus,
    error: finished.error ?? undefined,
  }
}
