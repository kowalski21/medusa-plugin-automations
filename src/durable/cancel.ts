import { randomUUID } from "node:crypto"
import { MedusaContainer } from "@medusajs/framework/types"
import AutomationModuleService from "../modules/automation/service"
import { AUTOMATION_MODULE, NodeRun } from "../types"
import { seal } from "./execution-data"
import { deliverResumeCommand } from "./resume"

export type CancelResult = { canceled: boolean; status: string }

/** Cancel atomically; completing a parked engine step is a recoverable command. */
export async function cancelRun(container: MedusaContainer, runId: string): Promise<CancelResult> {
  const service: AutomationModuleService = container.resolve(AUTOMATION_MODULE)
  let childLoopId: string | null = null
  const result = await service.mutateRun<CancelResult>(runId, async (run, context) => {
    if (run.status !== "running" && run.status !== "waiting") return { value: { canceled: false, status: run.status } }
    if (run.loop_id) await service.updateAutomationLoops({ id: run.loop_id, next_check_at: new Date() }, context)
    childLoopId = run.loop_id ?? null
    const now = new Date().toISOString()
    const items = ((run.node_runs as { items?: NodeRun[] } | null)?.items ?? []).map((item) => {
      if (item.status !== "waiting") return item
      const { pending, ...rest } = item
      return { ...rest, status: "canceled", error: "Canceled while waiting", finished_at: now }
    })
    const command = !run.resume_command && run.execution_mode === "durable" && run.wait_step_id && run.version !== null
      ? { resume_command: seal(container, { token: randomUUID(), stepId: run.wait_step_id, skipped: true, branch: "main" }), resume_retry_at: new Date() }
      : {}
    return {
      value: { canceled: true, status: "canceled" },
      patch: {
        status: "canceled", error: "Canceled", waiting_until: null, reminder_at: null,
        start_pending: false, start_retry_at: null, finished_at: new Date(), node_runs: { items }, ...command,
      },
    }
  })
  if (result.canceled) {
    const { advanceLoop, nudgeLoop } = require("./loops") as typeof import("./loops")
    nudgeLoop(container, childLoopId)
    const loops = await service.listAutomationLoops({ parent_run_id: runId, status: "active" }, { select: ["id"], take: null })
    for (const loop of loops) {
      await service.updateAutomationLoops({ id: loop.id, next_check_at: new Date() })
      await advanceLoop(container, loop.id)
    }
    await deliverResumeCommand(container, runId)
  }
  return result
}
