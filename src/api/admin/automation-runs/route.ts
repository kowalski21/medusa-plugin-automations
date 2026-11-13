import {
  AuthenticatedMedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import AutomationModuleService from "../../../modules/automation/service"
import { AUTOMATION_MODULE } from "../../../types"
import { retentionDays } from "../../../retention"
import { parsePagination, parseRunFilters, searchPattern } from "../automations/helpers"

/**
 * Runs of every automation, newest first. Query: `status`, `from`, `to`,
 * `automation_id`, `q` (matches the automation's name, the run id or the
 * error), `limit`, `offset`. Each run comes with its automation's name; the
 * node log is left out, it is read with the single run.
 */
export const GET = async (
  req: AuthenticatedMedusaRequest,
  res: MedusaResponse
) => {
  const service: AutomationModuleService = req.scope.resolve(AUTOMATION_MODULE)
  const { skip, take } = parsePagination(req.query)
  const filters = parseRunFilters(req.query)

  const q = typeof req.query.q === "string" ? req.query.q.trim() : ""
  if (q) {
    const pattern = searchPattern(q)
    const byName = await service.listAutomations(
      { name: { $ilike: pattern } },
      { select: ["id"], take: 1000 }
    )
    filters.$or = [
      ...(byName.length ? [{ automation_id: byName.map((a) => a.id) }] : []),
      { id: { $ilike: pattern } },
      { error: { $ilike: pattern } },
    ]
  }

  const [runs, count] = await service.listAndCountAutomationRuns(filters, {
    select: [
      "id",
      "status",
      "trigger",
      "error",
      "execution_mode",
      "version",
      "waiting_until",
      "created_at",
      "finished_at",
      "automation_id",
    ],
    skip,
    take,
    order: { created_at: "DESC" },
  })

  const ids = [...new Set(runs.map((run) => run.automation_id))]
  const automations = ids.length
    ? await service.listAutomations({ id: ids }, { select: ["id", "name"], take: ids.length })
    : []
  const names = new Map(automations.map((a) => [a.id, a.name]))

  res.json({
    runs: runs.map((run) => ({ ...run, automation_name: names.get(run.automation_id) ?? null })),
    count,
    /** Finished runs older than this many days are deleted; null means they are kept. */
    retention_days: retentionDays(),
    offset: skip,
    limit: take,
  })
}
