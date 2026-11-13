import {
  AuthenticatedMedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import AutomationModuleService from "../../../modules/automation/service"
import { activateDurableVersion } from "../../../durable"
import { scheduleFor } from "../../../scheduling/cron"
import {
  AUTOMATION_MODULE,
  AutomationExecutionMode,
  AutomationGraph,
  AutomationTriggerType,
} from "../../../types"
import {
  DEFAULT_GRAPH,
  assertValidAutomation,
  assertValidErrorHandler,
  generateWebhookToken,
  parseFilters,
  parsePagination,
} from "./helpers"
import { AdminCreateAutomationType } from "./validators"

export const GET = async (
  req: AuthenticatedMedusaRequest,
  res: MedusaResponse
) => {
  const service: AutomationModuleService = req.scope.resolve(AUTOMATION_MODULE)
  const { skip, take } = parsePagination(req.query)

  const filters = parseFilters(req.query)

  // in_progress=true: only automations with a run that is executing or waiting
  if (req.query.in_progress === "true") {
    const unfinishedRuns = await service.listAutomationRuns(
      { status: ["running", "waiting"] },
      { select: ["id", "automation_id"], take: 5000 }
    )
    const ids = [...new Set(unfinishedRuns.map((run) => run.automation_id))]
    // an empty list would mean "no condition", so match nothing explicitly
    filters.id = ids.length ? ids : ["automation_none"]
  }

  const [automations, count] = await service.listAndCountAutomations(
    filters,
    { skip, take, order: { created_at: "DESC" } }
  )

  // how many runs of each automation have not finished: executing, or parked on a wait
  const unfinished = automations.length
    ? await service.listAutomationRuns(
        { automation_id: automations.map((a) => a.id), status: ["running", "waiting"] },
        { select: ["id", "automation_id", "status"], take: 5000 }
      )
    : []
  const tally = new Map<string, { running_runs: number; waiting_runs: number }>()
  for (const run of unfinished) {
    const entry = tally.get(run.automation_id) ?? { running_runs: 0, waiting_runs: 0 }
    if (run.status === "waiting") entry.waiting_runs += 1
    else entry.running_runs += 1
    tally.set(run.automation_id, entry)
  }

  res.json({
    automations: automations.map((automation) => ({
      ...automation,
      running_runs: tally.get(automation.id)?.running_runs ?? 0,
      waiting_runs: tally.get(automation.id)?.waiting_runs ?? 0,
    })),
    count,
    offset: skip,
    limit: take,
  })
}

export const POST = async (
  req: AuthenticatedMedusaRequest<AdminCreateAutomationType>,
  res: MedusaResponse
) => {
  const service: AutomationModuleService = req.scope.resolve(AUTOMATION_MODULE)
  const body = req.validatedBody

  const graph: AutomationGraph = body.graph ?? DEFAULT_GRAPH
  const triggerType: AutomationTriggerType = body.trigger_type ?? "manual"

  const mode: AutomationExecutionMode = body.execution_mode ?? "simple"

  assertValidAutomation({
    graph,
    trigger_type: triggerType,
    trigger_event: body.trigger_event,
    trigger_cron: body.trigger_cron,
    trigger_timezone: body.trigger_timezone,
    execution_mode: mode,
  })

  await assertValidErrorHandler(service, body.error_automation_id)

  const isCron = triggerType === "cron"
  const active = body.is_active ?? false

  const automation = await service.createAutomations({
    name: body.name,
    description: body.description ?? null,
    is_active: active,
    trigger_type: triggerType,
    trigger_event: body.trigger_event ?? null,
    error_automation_id: body.error_automation_id ?? null,
    trigger_cron: isCron ? body.trigger_cron!.trim() : null,
    trigger_timezone: isCron ? body.trigger_timezone ?? null : null,
    next_run_at: scheduleFor({
      is_active: active,
      trigger_type: triggerType,
      trigger_cron: body.trigger_cron,
      trigger_timezone: body.trigger_timezone,
    }),
    execution_mode: mode,
    version: 1,
    webhook_token: generateWebhookToken(),
    graph: graph as unknown as Record<string, unknown>,
    variables: body.variables ?? null,
    metadata: body.metadata ?? null,
  })

  await service.createAutomationVersions({
    automation_id: automation.id,
    version: 1,
    graph: graph as unknown as Record<string, unknown>,
  })

  if (mode === "durable") {
    try {
      await activateDurableVersion(service, automation.id, 1)
    } catch (error) {
      await service.deleteAutomationVersions({ automation_id: automation.id })
      await service.deleteAutomations([automation.id])
      throw error
    }
  }

  service.clearEventTriggerCache()

  res.status(201).json({ automation })
}
