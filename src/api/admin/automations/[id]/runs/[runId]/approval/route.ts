import {
  AuthenticatedMedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import { MedusaError } from "@medusajs/framework/utils"
import AutomationModuleService from "../../../../../../../modules/automation/service"
import { AUTOMATION_MODULE, NodeRun } from "../../../../../../../types"
import { resumeWaitingRun } from "../../../../../../../durable/resume"
import { approvalResult } from "../../../../../../../nodes/builtin/approval"
import { AdminDecideApprovalType } from "../../../../validators"

/**
 * Approves or rejects the human approval a durable run is waiting on. The run continues
 * through the `approved` or `rejected` output of that node.
 */
export const POST = async (
  req: AuthenticatedMedusaRequest<AdminDecideApprovalType>,
  res: MedusaResponse
) => {
  const service: AutomationModuleService = req.scope.resolve(AUTOMATION_MODULE)
  const run = await service.retrieveAutomationRun(req.params.runId)

  if (run.automation_id !== req.params.id) {
    throw new MedusaError(MedusaError.Types.NOT_FOUND, `Run ${req.params.runId} does not belong to automation ${req.params.id}`)
  }
  const items = ((run.node_runs as { items?: NodeRun[] } | null)?.items ?? []) as NodeRun[]
  const waiting = items.find((item) => item.status === "waiting" && item.pending?.kind === "approval")
  if (run.status !== "waiting" || !waiting) {
    throw new MedusaError(MedusaError.Types.NOT_ALLOWED, "This run is not waiting for an approval (it may have been decided or timed out already)")
  }

  const { decision, comment } = req.validatedBody
  const result = (input: unknown) => approvalResult(input, decision, {
    comment: comment?.trim() || null,
    decided_by: (req as any).auth_context?.actor_id ?? null,
  })

  const resumed = await resumeWaitingRun(req.scope, run as any, result)
  if (!resumed) {
    throw new MedusaError(MedusaError.Types.UNEXPECTED_STATE, "The run could not be continued. Try again in a moment")
  }
  res.json({ run_id: run.id, node_id: waiting.node_id, decision })
}
