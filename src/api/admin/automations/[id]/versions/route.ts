import {
  AuthenticatedMedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import AutomationModuleService from "../../../../../modules/automation/service"
import { diffGraphs, describeDiff } from "../../../../../runner/graph-diff"
import { AUTOMATION_MODULE, AutomationGraph } from "../../../../../types"

/**
 * The versions of an automation, newest first. Each graph change (and each
 * change of execution mode) saves a version; `diff` says what changed from
 * the one before.
 */
export const GET = async (
  req: AuthenticatedMedusaRequest,
  res: MedusaResponse
) => {
  const service: AutomationModuleService = req.scope.resolve(AUTOMATION_MODULE)
  const automation = await service.retrieveAutomation(req.params.id)

  const rows = await service.listAutomationVersions(
    { automation_id: automation.id },
    { order: { version: "ASC" }, take: 500 }
  )

  let previous: AutomationGraph | null = null
  const versions = rows.map((row) => {
    const graph = row.graph as unknown as AutomationGraph
    const diff = diffGraphs(previous, graph)
    previous = graph
    return {
      version: row.version,
      created_at: row.created_at,
      nodes: graph.nodes.length,
      connections: graph.connections.length,
      diff,
      summary: describeDiff(diff),
    }
  })

  res.json({ versions: versions.reverse(), current: automation.version })
}
