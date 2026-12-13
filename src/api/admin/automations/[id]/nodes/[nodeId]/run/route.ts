import {
  AuthenticatedMedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import { MedusaError } from "@medusajs/framework/utils"
import AutomationModuleService from "../../../../../../../modules/automation/service"
import { runSingleNode } from "../../../../../../../runner/run-single-node"
import { AUTOMATION_MODULE, AutomationGraph, AutomationNode } from "../../../../../../../types"
import { AdminRunNodeType } from "../../../../validators"

/**
 * Runs one node of the saved graph on its own, for real, without a run
 * record. Settings in the body (the editor's unsaved ones) replace the saved
 * ones for this call.
 */
export const POST = async (
  req: AuthenticatedMedusaRequest<AdminRunNodeType>,
  res: MedusaResponse
) => {
  const service: AutomationModuleService = req.scope.resolve(AUTOMATION_MODULE)
  const automation = await service.retrieveAutomation(req.params.id)
  const graph = automation.graph as AutomationGraph
  const body = req.validatedBody

  const saved = graph.nodes.find((n) => n.id === req.params.nodeId)
  const type = saved?.type ?? body.type
  if (!type) {
    throw new MedusaError(MedusaError.Types.NOT_FOUND, "Node not found: save the automation or send its type")
  }
  const node: AutomationNode = {
    id: req.params.nodeId,
    name: saved?.name ?? req.params.nodeId,
    type,
    parameters: body.parameters ?? saved?.parameters,
  }

  const [runs] = await service.listAndCountAutomationRuns(
    { automation_id: automation.id },
    { take: 10, order: { created_at: "DESC" } }
  )
  // the newest run that reached this node, or failing that the newest run
  const items = (run: any) => (run.node_runs?.items ?? []) as any[]
  const lastRun = runs.find((r: any) => items(r).some((n) => n.node_id === node.id)) ?? runs[0]

  const result = await runSingleNode({
    graph,
    node,
    automation: { id: automation.id, name: automation.name, variables: automation.variables as any },
    container: req.scope,
    actorId: req.auth_context?.actor_id,
    lastRun: lastRun
      ? { id: lastRun.id, trigger: lastRun.trigger as any, node_runs: items(lastRun) }
      : null,
    input: body.input,
    validateOnly: body.validate_only,
  })

  res.json(result)
}
