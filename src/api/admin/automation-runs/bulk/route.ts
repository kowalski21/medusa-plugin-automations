import {
  AuthenticatedMedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import AutomationModuleService from "../../../../modules/automation/service"
import { AUTOMATION_MODULE } from "../../../../types"
import { cancelRun } from "../../../../durable"
import { AdminBulkRunsType } from "../../automations/validators"

const FINISHED = ["success", "failed", "canceled"]

/**
 * Acts on several runs at once. `cancel` stops the ones that are running or waiting and
 * skips the rest; `delete` removes the finished ones (running and waiting runs are skipped:
 * stop them first). Answers with how many were done and how many skipped.
 */
export const POST = async (
  req: AuthenticatedMedusaRequest<AdminBulkRunsType>,
  res: MedusaResponse
) => {
  const service: AutomationModuleService = req.scope.resolve(AUTOMATION_MODULE)
  const { action, ids } = req.validatedBody
  const unique = [...new Set(ids)]
  const runs = await service.listAutomationRuns({ id: unique }, { select: ["id", "status"], take: unique.length })

  let done = 0
  if (action === "cancel") {
    for (const run of runs) {
      if (run.status !== "running" && run.status !== "waiting") continue
      if ((await cancelRun(req.scope, run.id)).canceled) done++
    }
  } else {
    const removable = runs.filter((run) => FINISHED.includes(run.status)).map((run) => run.id)
    if (removable.length) await service.deleteAutomationRuns(removable)
    done = removable.length
  }
  res.json({ action, done, skipped: unique.length - done })
}
