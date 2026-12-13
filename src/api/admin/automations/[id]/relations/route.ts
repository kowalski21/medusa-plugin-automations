import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import type Service from "../../../../../modules/automation/service"
import { AUTOMATION_MODULE, type AutomationGraph } from "../../../../../types"

export const GET = async (req: AuthenticatedMedusaRequest, res: MedusaResponse) => {
  const service: Service = req.scope.resolve(AUTOMATION_MODULE)
  const id = req.params.id
  if (typeof req.query.run === "string") {
    const db: any = req.scope.resolve(ContainerRegistrationKeys.PG_CONNECTION)
    const { rows } = await db.raw(
      `select id, automation_id, version, status, trigger->'parent'->>'node_id' as node_id
     from automation_run where deleted_at is null and trigger->'parent'->>'automation_id' = ?
     and trigger->'parent'->>'run_id' = ? order by created_at asc`,
      [id, req.query.run],
    )
    return res.json({ children: rows })
  }
  const all = await service.listAutomations({}, { select: ["id", "name", "graph"], take: null })
  const parents = all
    .filter((a) =>
      (a.graph as AutomationGraph).nodes.some(
        (n) => n.type === "run_automation" && n.parameters?.automation_id === id,
      ),
    )
    .map((a) => ({ id: a.id, name: a.name }))
  res.json({ parents })
}
