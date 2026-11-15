import { PUBLIC_RUN_FIELDS } from "../../../../public-run"
import {
  AuthenticatedMedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import { MedusaError } from "@medusajs/framework/utils"
import AutomationModuleService from "../../../../../../../modules/automation/service"
import { AUTOMATION_MODULE, NodeRun } from "../../../../../../../types"
import { startAutomationRun } from "../../../../../../../durable"

/**
 * Retries a failed run from the node that failed. A new run is made: the
 * nodes that succeeded are copied into it, marked `reused`, and not run again.
 * It uses the graph version the failed run used.
 */
export const POST = async (
  req: AuthenticatedMedusaRequest,
  res: MedusaResponse
) => {
  const service: AutomationModuleService = req.scope.resolve(AUTOMATION_MODULE)
  const failed = await service.retrieveAutomationRun(req.params.runId)

  if (failed.automation_id !== req.params.id) {
    throw new MedusaError(MedusaError.Types.NOT_FOUND, `Run ${req.params.runId} does not belong to automation ${req.params.id}`)
  }
  if (failed.status !== "failed") {
    throw new MedusaError(MedusaError.Types.NOT_ALLOWED, "Only a failed run can be retried")
  }
  if (failed.execution_mode !== "simple") {
    throw new MedusaError(
      MedusaError.Types.NOT_ALLOWED,
      "A failed durable run was rolled back, so it cannot continue from its failed node. Run the automation again instead"
    )
  }
  const automation = await service.retrieveAutomation(failed.automation_id)
  if (automation.execution_mode !== "simple") {
    throw new MedusaError(
      MedusaError.Types.NOT_ALLOWED,
      "This automation is durable now, so a run made in simple mode cannot be continued. Run the automation again instead"
    )
  }
  const items = ((failed.node_runs as { items?: NodeRun[] } | null)?.items ?? []) as NodeRun[]
  if (items[items.length - 1]?.status !== "failed") {
    throw new MedusaError(MedusaError.Types.NOT_ALLOWED, "This run did not stop at a failed node, so there is nothing to continue from")
  }

  const result = await startAutomationRun({
    container: req.scope,
    automationId: failed.automation_id,
    trigger: failed.trigger as any,
    resumeFromRunId: failed.id,
  })

  const run = await service.retrieveAutomationRun(result.run_id, { select: [...PUBLIC_RUN_FIELDS] })
  res.status(201).json({ run })
}
