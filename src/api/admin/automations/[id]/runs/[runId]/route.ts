import { PUBLIC_RUN_FIELDS } from "../../../public-run"
import {
  AuthenticatedMedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import { MedusaError } from "@medusajs/framework/utils"
import AutomationModuleService from "../../../../../../modules/automation/service"
import { AUTOMATION_MODULE } from "../../../../../../types"
import { withProgress } from "../../../run-progress"

/** One run of an automation, with its node log. */
export const GET = async (
  req: AuthenticatedMedusaRequest,
  res: MedusaResponse
) => {
  const service: AutomationModuleService = req.scope.resolve(AUTOMATION_MODULE)
  const run = await service.retrieveAutomationRun(req.params.runId, { select: [...PUBLIC_RUN_FIELDS] })

  if (run.automation_id !== req.params.id) {
    throw new MedusaError(
      MedusaError.Types.NOT_FOUND,
      `Run ${req.params.runId} does not belong to automation ${req.params.id}`
    )
  }
  const [shown] = await withProgress([run], req.scope)
  res.json({ run: shown })
}
