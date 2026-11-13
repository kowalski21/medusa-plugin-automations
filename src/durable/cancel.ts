import { Modules } from "@medusajs/framework/utils"
import { StepResponse } from "@medusajs/framework/workflows-sdk"
import { MedusaContainer } from "@medusajs/framework/types"
import AutomationModuleService from "../modules/automation/service"
import { AUTOMATION_MODULE, NodeRun } from "../types"
import { ensureVersionCompiled } from "./registry"

export type CancelResult = { canceled: boolean; status: string }

/**
 * Stops a run that is running or waiting. Nothing is rolled back: what the nodes already did
 * stays done, and the run keeps its log up to here.
 *
 * - A simple run is marked canceled; its executor sees that within a second, aborts the node
 *   that is running (an HTTP request is cut off) and starts no other.
 * - A durable run is marked canceled; steps that have not started skip themselves. If it is
 *   parked on a wait or an approval, that step is completed so the workflow can finish.
 * - A run that already finished is left alone.
 */
export async function cancelRun(container: MedusaContainer, runId: string): Promise<CancelResult> {
  const service: AutomationModuleService = container.resolve(AUTOMATION_MODULE)
  const run = await service.retrieveAutomationRun(runId)
  if (run.status !== "running" && run.status !== "waiting") {
    return { canceled: false, status: run.status }
  }

  const now = new Date().toISOString()
  const items = ((run.node_runs as { items?: NodeRun[] } | null)?.items ?? []).map((item) => {
    if (item.status !== "waiting") return item
    const { pending, ...rest } = item
    return { ...rest, status: "canceled" as const, error: "Canceled while waiting", finished_at: now }
  })
  const stepId = run.wait_step_id

  await service.updateAutomationRuns({
    id: run.id,
    status: "canceled",
    error: "Canceled",
    waiting_until: null,
    wait_step_id: null,
    finished_at: new Date(),
    node_runs: { items },
  })

  if (run.execution_mode === "durable" && stepId && run.version !== null) {
    try {
      const workflowId = await ensureVersionCompiled(service, run.automation_id, run.version)
      await container.resolve(Modules.WORKFLOW_ENGINE).setStepSuccess({
        idempotencyKey: { action: "invoke", transactionId: run.id, stepId, workflowId },
        stepResponse: new StepResponse({ skipped: true }),
      })
    } catch {
      // the workflow may already be gone; the run is closed either way
    }
  }
  return { canceled: true, status: "canceled" }
}
