import { PUBLIC_RUN_FIELDS } from "../../public-run"
import {
  AuthenticatedMedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import AutomationModuleService from "../../../../../modules/automation/service"
import { AUTOMATION_MODULE } from "../../../../../types"
import { parsePagination } from "../../helpers"

export const GET = async (
  req: AuthenticatedMedusaRequest,
  res: MedusaResponse
) => {
  const service: AutomationModuleService = req.scope.resolve(AUTOMATION_MODULE)
  const { skip, take } = parsePagination(req.query)

  const [runs, count] = await service.listAndCountAutomationRuns(
    { automation_id: req.params.id },
    { select: [...PUBLIC_RUN_FIELDS], skip, take, order: { created_at: "DESC" } }
  )

  res.json({ runs, count, offset: skip, limit: take })
}
