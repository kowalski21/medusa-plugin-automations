import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import { StepResponse } from "@medusajs/framework/workflows-sdk"
import { MedusaContainer } from "@medusajs/framework/types"
import AutomationModuleService from "../modules/automation/service"
import { getNode } from "../nodes"
import { AUTOMATION_MODULE, NodeRun } from "../types"
import { ensureVersionCompiled } from "./registry"

type WaitingRun = {
  id: string
  automation_id: string
  version: number | null
  node_runs: unknown
  waiting_until?: Date | null
  wait_step_id?: string | null
}

export type ResumeResult = { output?: unknown; branch?: string }

/**
 * Wakes the waiting node of a durable run. Without `result` the node passes its input on
 * through `main`, which is what a wait does when its time is up. The run is claimed first (its
 * wait is cleared) so two callers cannot both resume it, and the wait is put back if the
 * workflow engine refuses. Returns false when there was nothing to resume.
 */
export async function resumeWaitingRun(
  container: MedusaContainer,
  run: WaitingRun,
  result: ResumeResult = {}
): Promise<boolean> {
  const service: AutomationModuleService = container.resolve(AUTOMATION_MODULE)
  const engine = container.resolve(Modules.WORKFLOW_ENGINE)
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)

  // a run that was canceled (or already resumed) since it was listed stays as it is
  const current = await service.retrieveAutomationRun(run.id)
  if (current.status !== "waiting") return false

  const stepId = run.wait_step_id
  const items = [...((run.node_runs as { items?: NodeRun[] })?.items ?? [])]
  const waiting = items.find((item) => item.status === "waiting")
  if (!stepId || !waiting || run.version === null) return false

  const output = "output" in result ? result.output : waiting.input
  const branch = result.branch ?? "main"

  await service.updateAutomationRuns({
    id: run.id,
    status: "running" as const,
    waiting_until: null,
    wait_step_id: null,
    node_runs: {
      items: items.map((item) => {
        if (item !== waiting) return item
        const { pending, ...rest } = item
        return { ...rest, status: "success" as const, output, branch, finished_at: new Date().toISOString() }
      }),
    },
  })

  try {
    const workflowId = await ensureVersionCompiled(service, run.automation_id, run.version)
    await engine.setStepSuccess({
      idempotencyKey: { action: "invoke", transactionId: run.id, stepId, workflowId },
      stepResponse: new StepResponse({ skipped: false, output, branch }),
    })
    return true
  } catch (error) {
    logger.error(`Automation run ${run.id} could not be resumed: ${(error as Error).message}`)
    await service.updateAutomationRuns({
      id: run.id,
      status: "waiting",
      waiting_until: run.waiting_until,
      wait_step_id: stepId,
      node_runs: { items },
    })
    return false
  }
}

/** What a node gives when its wait runs out: its own `timeoutResult`, else its input on `main`. */
export function timeoutResultFor(waiting: NodeRun): ResumeResult {
  const definition = getNode(waiting.node_type)
  if (definition?.timeoutResult) {
    const { output, branch } = definition.timeoutResult(waiting.input)
    return { output, branch }
  }
  return {}
}
