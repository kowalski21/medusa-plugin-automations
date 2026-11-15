import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import { MedusaContainer } from "@medusajs/framework/types"
import AutomationModuleService from "../modules/automation/service"
import { AUTOMATION_MODULE, NodeRun } from "../types"
import { durableWorkflowName } from "./compile"
import { notifyRunFailed } from "../failure-handler"
import { deliverPendingResumes, resumeWaitingRun, timeoutResultFor } from "./resume"

const BATCH_SIZE = 100

/**
 * Delivers persisted decisions and atomically queues timeouts for due waits.
 */
export async function resumeDueWaits(
  container: MedusaContainer,
  now = new Date()
): Promise<number> {
  const service: AutomationModuleService = container.resolve(AUTOMATION_MODULE)

  await deliverPendingResumes(container)

  const due = await service.listAutomationRuns(
    { status: "waiting", waiting_until: { $lte: now } },
    { take: BATCH_SIZE }
  )

  let resumed = 0
  for (const run of due) {
    const items = (run.node_runs as { items?: NodeRun[] })?.items ?? []
    const waiting = items.find((item) => item.status === "waiting")
    if (!waiting) continue
    try {
      if (await resumeWaitingRun(container, run as any, (input) => timeoutResultFor(waiting, input))) resumed++
    } catch (error) {
      container.resolve(ContainerRegistrationKeys.LOGGER).error(`Automation run ${run.id} could not queue its timeout: ${(error as Error).message}`)
    }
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
      resume_retry_at: null,
      start_pending: false,
      updated_at: { $lt: new Date(now.getTime() - olderThanMs) },
    },
    { take: BATCH_SIZE }
  )

  let reaped = 0
  for (const run of stuck) {
    const changed = await service.mutateRun(run.id, (current) => {
      if (current.status !== "running" || current.resume_command || current.start_pending ||
        new Date(current.updated_at).getTime() >= now.getTime() - olderThanMs) return { value: false }
      return { value: true, patch: {
        status: "failed", error: `The run made no progress for ${Math.round(olderThanMs / 60_000)} minutes and was marked failed`, finished_at: new Date(),
      } }
    })
    if (!changed) continue
    reaped++
    await notifyRunFailed(container, run.id)
    if (run.version !== null) {
      try {
        await engine.cancel?.(durableWorkflowName(run.automation_id, run.version), { transactionId: run.id })
      } catch {
        // The engine row may be gone or already finished; the run is closed.
      }
    }
  }

  return reaped
}
