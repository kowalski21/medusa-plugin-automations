import { PUBLIC_RUN_FIELDS } from "../../public-run"
import {
  AuthenticatedMedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import AutomationModuleService from "../../../../../modules/automation/service"
import { AUTOMATION_MODULE } from "../../../../../types"
import { startAutomationRun } from "../../../../../durable"
import { AdminRunAutomationType } from "../../validators"

/** Runs an automation now, whatever its trigger type or active state. */
export const POST = async (
  req: AuthenticatedMedusaRequest<AdminRunAutomationType>,
  res: MedusaResponse
) => {
  const service: AutomationModuleService = req.scope.resolve(AUTOMATION_MODULE)
  const automation = await service.retrieveAutomation(req.params.id)

  const result = await startAutomationRun({
    container: req.scope,
    automationId: automation.id,
    trigger: { type: "manual", data: req.validatedBody.data ?? {} },
  })

  const run = await service.retrieveAutomationRun(result.run_id, { select: [...PUBLIC_RUN_FIELDS] })

  res.json({ run })
}
