import { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { MedusaError } from "@medusajs/framework/utils"
import AutomationModuleService from "../../../../../../../../../modules/automation/service"
import { AUTOMATION_MODULE } from "../../../../../../../../../types"

/** Public iteration summaries deliberately exclude private execution checkpoints. */
export const GET = async (req: AuthenticatedMedusaRequest, res: MedusaResponse) => {
  const service: AutomationModuleService = req.scope.resolve(AUTOMATION_MODULE)
  const parent = await service.retrieveAutomationRun(req.params.runId)
  const loop = await service.retrieveAutomationLoop(req.params.loopId)
  if (parent.automation_id !== req.params.id || loop.parent_run_id !== parent.id) {
    throw new MedusaError(MedusaError.Types.NOT_FOUND, "Loop not found for this run")
  }
  const iterations = await service.listAutomationRuns({ loop_id: loop.id }, {
    select: ["id", "iteration", "status", "error", "node_runs", "created_at", "finished_at"], order: { iteration: "ASC" }, take: 1000,
  })
  res.json({ iterations })
}
