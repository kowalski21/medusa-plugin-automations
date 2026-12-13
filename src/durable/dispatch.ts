import { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import AutomationModuleService from "../modules/automation/service"
import { AUTOMATION_MODULE, AutomationRunStatus, AutomationTrigger } from "../types"
import { runAutomationWorkflow } from "../workflows/run-automation"
import { unseal } from "./execution-data"
import { DurableRunInput } from "./compile"
import { ensureVersionCompiled } from "./registry"

export type StartedRun = { run_id: string; status: AutomationRunStatus; error?: string }

/** Creation is persisted before dispatch. Child calls can return immediately and poll by id. */
export async function startAutomationRun(args: {
  container: MedusaContainer
  automationId: string
  trigger: AutomationTrigger
  resumeFromRunId?: string
  version?: number
  startKey?: string
  startOnly?: boolean
}): Promise<StartedRun> {
  const { container, automationId, trigger, resumeFromRunId, startKey, startOnly } = args
  const service: AutomationModuleService = container.resolve(AUTOMATION_MODULE)
  const run = await service.prepareRun(automationId, trigger, startKey, resumeFromRunId, args.version)
  if (startOnly) {
    void dispatchPreparedRun(container, run.id).catch((error) => {
      container.resolve(ContainerRegistrationKeys.LOGGER).error(`Automation run ${run.id} dispatch will be retried: ${error.message}`)
    })
  } else {
    await dispatchPreparedRun(container, run.id)
  }
  let current = await service.retrieveAutomationRun(run.id)
  // A recovery worker may claim a fresh command before this caller. Simple-mode
  // callers still wait for the result, regardless of which dispatcher owns it.
  while (!startOnly && current.execution_mode === "simple" && current.status === "running") {
    await new Promise((resolve) => setTimeout(resolve, 100))
    current = await service.retrieveAutomationRun(run.id)
  }
  return { run_id: current.id, status: current.status as AutomationRunStatus, error: current.error ?? undefined }
}

export async function dispatchPreparedRun(container: MedusaContainer, runId: string): Promise<boolean> {
  const service: AutomationModuleService = container.resolve(AUTOMATION_MODULE)
  const run = await service.mutateRun(runId, (current) => {
    if (!current.start_pending || current.status !== "running" || (current.start_retry_at && new Date(current.start_retry_at).getTime() > Date.now())) return { value: null }
    return { value: current, patch: { start_retry_at: new Date(Date.now() + 60_000), transaction_id: runId } }
  })
  if (!run) return false
  try {
    if (run.execution_mode === "durable") {
      const workflowId = await ensureVersionCompiled(service, run.automation_id, run.version, run.scope_id)
      const input: DurableRunInput = {
        run_id: run.id, automation_id: run.automation_id, version: run.version,
        started_at: new Date(run.created_at).toISOString(), trigger: run.input_data ? unseal<AutomationTrigger>(container, run.input_data) : run.trigger,
      }
      await container.resolve(Modules.WORKFLOW_ENGINE).run(workflowId, {
        input: input as any, transactionId: run.id, throwOnError: false,
      })
    } else {
      await runAutomationWorkflow(container).run({
        context: { transactionId: run.id },
        input: { automation_id: run.automation_id, trigger: run.trigger, resume_from_run_id: run.resume_from_run_id ?? undefined, run_id: run.id },
      })
    }
    await service.mutateRun(run.id, () => ({ value: true, patch: { start_pending: false, start_retry_at: null } }))
    return true
  } catch (error) {
    const current = await service.retrieveAutomationRun(runId)
    if (current.status !== "running") {
      await service.mutateRun(runId, () => ({ value: true, patch: { start_pending: false, start_retry_at: null } }))
      return true
    }
    // A transport failure may follow successful engine acceptance. Reuse the transaction id;
    // never create a replacement run or erase a completed result.
    container.resolve(ContainerRegistrationKeys.LOGGER).error(`Automation run ${runId} dispatch will be retried: ${(error as Error).message}`)
    return false
  }
}

export async function dispatchPendingRuns(container: MedusaContainer): Promise<number> {
  const service: AutomationModuleService = container.resolve(AUTOMATION_MODULE)
  const runs = await service.listAutomationRuns(
    { start_pending: true, status: "running", start_retry_at: { $lte: new Date() } },
    { take: 100, order: { start_retry_at: "ASC" } }
  )
  let dispatched = 0
  for (const run of runs) if (await dispatchPreparedRun(container, run.id)) dispatched++
  return dispatched
}
