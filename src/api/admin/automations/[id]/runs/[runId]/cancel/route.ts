import { PUBLIC_RUN_FIELDS } from "../../../../public-run"
import {
  AuthenticatedMedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import { MedusaError } from "@medusajs/framework/utils"
import AutomationModuleService from "../../../../../../../modules/automation/service"
import { AUTOMATION_MODULE } from "../../../../../../../types"
import { cancelRun } from "../../../../../../../durable"

/**
 * Stops a run that is running or waiting. Nothing is rolled back. A run that already
 * finished is refused with 400.
 */
export const POST = async (
  req: AuthenticatedMedusaRequest,
  res: MedusaResponse
) => {
  const service: AutomationModuleService = req.scope.resolve(AUTOMATION_MODULE)
  const run = await service.retrieveAutomationRun(req.params.runId)

  if (run.automation_id !== req.params.id) {
    throw new MedusaError(MedusaError.Types.NOT_FOUND, `Run ${req.params.runId} does not belong to automation ${req.params.id}`)
  }
  const result = await cancelRun(req.scope, run.id)
  if (!result.canceled) {
    throw new MedusaError(MedusaError.Types.NOT_ALLOWED, `This run is already ${result.status}, so it cannot be stopped`)
  }
  res.json({ run: await service.retrieveAutomationRun(run.id, { select: [...PUBLIC_RUN_FIELDS] }) })
}
