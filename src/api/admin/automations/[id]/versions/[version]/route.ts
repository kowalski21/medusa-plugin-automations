import {
  AuthenticatedMedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import { MedusaError } from "@medusajs/framework/utils"
import AutomationModuleService from "../../../../../../modules/automation/service"
import { AUTOMATION_MODULE } from "../../../../../../types"

/** One saved version of an automation, with its graph. */
export const GET = async (
  req: AuthenticatedMedusaRequest,
  res: MedusaResponse
) => {
  const service: AutomationModuleService = req.scope.resolve(AUTOMATION_MODULE)
  const version = Number(req.params.version)

  const [row] = Number.isInteger(version)
    ? await service.listAutomationVersions({
        automation_id: req.params.id,
        version,
      })
    : []

  if (!row) {
    throw new MedusaError(
      MedusaError.Types.NOT_FOUND,
      `Automation ${req.params.id} has no version ${req.params.version}`
    )
  }

  res.json({
    version: { version: row.version, created_at: row.created_at, graph: row.graph },
  })
}
