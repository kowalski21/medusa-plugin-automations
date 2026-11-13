import {
  AuthenticatedMedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import { getCatalog } from "../../../discovery"

/**
 * Workflows registered in the application, found automatically. Use
 * `GET /admin/automation-workflows/:id` for the input and output schema.
 * Query: `q` (search id, label and summary), `source`, `category`,
 * `include_hidden=true`.
 */
export const GET = async (
  req: AuthenticatedMedusaRequest,
  res: MedusaResponse
) => {
  const q = String(req.query.q ?? "").toLowerCase()
  const source = req.query.source ? String(req.query.source) : undefined
  const category = req.query.category ? String(req.query.category) : undefined

  const workflows = getCatalog({ includeHidden: req.query.include_hidden === "true" }).filter(
    (workflow) =>
      (!source || workflow.source === source) &&
      (!category || workflow.category === category) &&
      (!q ||
        `${workflow.id} ${workflow.label} ${workflow.summary ?? ""}`
          .toLowerCase()
          .includes(q))
  )

  res.json({ workflows, count: workflows.length })
}
