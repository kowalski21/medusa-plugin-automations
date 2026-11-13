import {
  AuthenticatedMedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import AutomationModuleService from "../../../modules/automation/service"
import { AUTOMATION_MODULE, NodeRun } from "../../../types"

/** The human approvals that runs are waiting on right now, oldest first. */
export const GET = async (
  req: AuthenticatedMedusaRequest,
  res: MedusaResponse
) => {
  const service: AutomationModuleService = req.scope.resolve(AUTOMATION_MODULE)
  const runs = await service.listAutomationRuns(
    { status: "waiting" },
    { take: 500, order: { created_at: "ASC" } }
  )

  const rows = runs.flatMap((run) => {
    const items = ((run.node_runs as { items?: NodeRun[] } | null)?.items ?? []) as NodeRun[]
    const waiting = items.find((item) => item.status === "waiting" && item.pending?.kind === "approval")
    return waiting
      ? [{
          run_id: run.id,
          automation_id: run.automation_id,
          node_id: waiting.node_id,
          node_name: waiting.node_name,
          title: waiting.pending!.title,
          message: waiting.pending!.message ?? null,
          input: waiting.input,
          requested_at: waiting.started_at,
          expires_at: run.waiting_until ?? null,
          remind_at: waiting.pending!.remind_at ?? null,
          reminded_at: waiting.pending!.reminded_at ?? null,
          reminder_error: waiting.pending!.reminder_error ?? null,
        }]
      : []
  })

  const ids = [...new Set(rows.map((r) => r.automation_id))]
  const automations = ids.length ? await service.listAutomations({ id: ids }, { select: ["id", "name"], take: ids.length }) : []
  const names = new Map(automations.map((a) => [a.id, a.name]))

  res.json({ approvals: rows.map((r) => ({ ...r, automation_name: names.get(r.automation_id) ?? r.automation_id })) })
}
