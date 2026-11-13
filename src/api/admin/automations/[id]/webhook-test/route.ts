import {
  AuthenticatedMedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import { MedusaError } from "@medusajs/framework/utils"
import AutomationModuleService from "../../../../../modules/automation/service"
import { AUTOMATION_MODULE } from "../../../../../types"
import { triggersOf } from "../../../../../triggers"
import { readState, startListening, stopListening } from "../../../../../webhook-test"

/** What the test URL is doing: listening, or holding a captured call. */
export const GET = async (req: AuthenticatedMedusaRequest, res: MedusaResponse) => {
  const state = await readState(req.scope, req.params.id)
  res.json({
    listening: Boolean(state?.listening),
    expires_at: state?.listening ? state.expires_at : null,
    captured: state?.captured ?? null,
  })
}

/** Starts listening for one test call, and forgets an earlier capture. */
export const POST = async (req: AuthenticatedMedusaRequest, res: MedusaResponse) => {
  const service: AutomationModuleService = req.scope.resolve(AUTOMATION_MODULE)
  const automation = await service.retrieveAutomation(req.params.id)

  if (!triggersOf(automation as any).some((t) => t.type === "webhook")) {
    throw new MedusaError(MedusaError.Types.INVALID_DATA, "Add a webhook trigger to this automation first")
  }

  const state = await startListening(req.scope, automation.id)
  res.json({ listening: true, expires_at: state.expires_at, captured: null })
}

/** Stops listening and forgets what was captured. */
export const DELETE = async (req: AuthenticatedMedusaRequest, res: MedusaResponse) => {
  await stopListening(req.scope, req.params.id)
  res.json({ listening: false, expires_at: null, captured: null })
}
