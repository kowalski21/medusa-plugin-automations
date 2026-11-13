import { Modules } from "@medusajs/framework/utils"
import { MedusaContainer } from "@medusajs/framework/types"
import AutomationModuleService from "../modules/automation/service"
import { AUTOMATION_MODULE, NodeRun } from "../types"
import { durableWorkflowName } from "./compile"
import { notifyRunFailed } from "../failure-handler"
import { resumeWaitingRun, timeoutResultFor } from "./resume"

const BATCH_SIZE = 100

/**
 * Resumes durable runs whose wait is over. Safe to call from several
 * processes: a run is claimed by clearing its wait before the step is
 * completed, and put back if completing it fails.
 */
export async function resumeDueWaits(
  container: MedusaContainer,
  now = new Date()
): Promise<number> {
  const service: AutomationModuleService = container.resolve(AUTOMATION_MODULE)

  const due = await service.listAutomationRuns(
    { status: "waiting", waiting_until: { $lte: now } },
    { take: BATCH_SIZE }
  )

  let resumed = 0
  for (const run of due) {
    const items = (run.node_runs as { items?: NodeRun[] })?.items ?? []
    const waiting = items.find((item) => item.status === "waiting")
    if (!waiting) continue
    if (await resumeWaitingRun(container, run as any, timeoutResultFor(waiting))) resumed++
  }

  return resumed
}

/**
 * Fails durable runs that have made no progress for too long, for example
 * after a process died while its workflow's jobs were being handled by a
 * worker that did not know the workflow. Waiting runs are left alone.
 */
export async function reapStuckRuns(
  container: MedusaContainer,
  { olderThanMs = 60 * 60 * 1000, now = new Date() } = {}
): Promise<number> {
  const service: AutomationModuleService = container.resolve(AUTOMATION_MODULE)
  const engine = container.resolve(Modules.WORKFLOW_ENGINE) as any

  const stuck = await service.listAutomationRuns(
    {
      execution_mode: "durable",
      status: "running",
      updated_at: { $lt: new Date(now.getTime() - olderThanMs) },
    },
    { take: BATCH_SIZE }
  )

  for (const run of stuck) {
    await service.updateAutomationRuns({
      id: run.id,
      status: "failed",
      error: `The run made no progress for ${Math.round(
        olderThanMs / 60_000
      )} minutes and was marked failed`,
      finished_at: new Date(),
    })
    await notifyRunFailed(container, run.id)

    if (run.version !== null) {
      try {
        await engine.cancel?.(durableWorkflowName(run.automation_id, run.version), {
          transactionId: run.id,
        })
      } catch {
        // The engine row may be gone or already finished; the run is closed.
      }
    }
  }

  return stuck.length
}
