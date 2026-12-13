import { checkDependencies } from "../../../runner/child-automation"
import {
  AuthenticatedMedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import AutomationModuleService from "../../../modules/automation/service"
import { activateDurableVersion } from "../../../durable"
import { scheduleTriggers } from "../../../scheduling/cron"
import { columnsFor } from "../../../triggers"
import {
  AUTOMATION_MODULE,
  AutomationExecutionMode,
  AutomationGraph,
} from "../../../types"
import {
  DEFAULT_GRAPH,
  assertValidAutomation,
  assertValidErrorHandler,
  generateWebhookToken,
  parseFilters,
  parsePagination,
  triggersFromBody,
} from "./helpers"
import { AdminCreateAutomationType } from "./validators"

export const GET = async (
  req: AuthenticatedMedusaRequest,
  res: MedusaResponse
) => {
  const service: AutomationModuleService = req.scope.resolve(AUTOMATION_MODULE)
  const { skip, take } = parsePagination(req.query)

  const filters = parseFilters(req.query)

  if(req.query.reusable==="true" || req.query.reusable==="library"){
    const all=await service.listAutomations(filters,{select:["id","name","graph"],take:null})
    const eligible=all.filter(a=>{
      const trigger=(a.graph as AutomationGraph).nodes.find(n=>n.type==="trigger")
      const contract=trigger?.parameters?.contract as {reusable?:boolean;allowed_parents?:string[]}|undefined
      if(req.query.reusable==="library")return contract?.reusable===true
      return contract?.reusable!==false && (!contract?.allowed_parents || contract.allowed_parents.includes(String(req.query.parent)))
    })
    filters.id=eligible.length?eligible.map(a=>a.id):["automation_none"]
  }

  // in_progress=true: only automations with a run that is executing or waiting
  if (req.query.in_progress === "true") {
    const unfinishedRuns = await service.listAutomationRuns(
      { status: ["running", "waiting"] },
      { select: ["id", "automation_id"], take: 5000 }
    )
    const ids = [...new Set(unfinishedRuns.map((run) => run.automation_id))]
    // an empty list would mean "no condition", so match nothing explicitly
    const matches=Array.isArray(filters.id)?ids.filter(id=>(filters.id as string[]).includes(id)):ids
    filters.id = matches.length ? matches : ["automation_none"]
  }

  const [automations, count] = await service.listAndCountAutomations(
    filters,
    { skip, take, order: { created_at: "DESC" } }
  )

  // how many runs of each automation have not finished: executing, or parked on a wait
  const unfinished = automations.length
    ? await service.listAutomationRuns(
        { automation_id: automations.map((a) => a.id), status: ["running", "waiting"] },
        { select: ["id", "automation_id", "status", "node_runs"], take: 5000 }
      )
    : []
  const tally = new Map<string, { running_runs: number; waiting_runs: number; awaiting_approval: number }>()
  for (const run of unfinished) {
    const entry = tally.get(run.automation_id) ?? { running_runs: 0, waiting_runs: 0, awaiting_approval: 0 }
    if (run.status === "waiting") {
      entry.waiting_runs += 1
      const items = ((run.node_runs as { items?: { status: string; pending?: { kind: string } }[] } | null)?.items ?? [])
      if (items.some((item) => item.status === "waiting" && item.pending?.kind === "approval")) entry.awaiting_approval += 1
    } else entry.running_runs += 1
    tally.set(run.automation_id, entry)
  }

  // the newest run of each, without its node log
  const latest = new Map<string, unknown>()
  await Promise.all(
    automations.map(async (automation) => {
      const [run] = await service.listAutomationRuns(
        { automation_id: automation.id },
        { select: ["id", "status", "error", "created_at", "finished_at"], take: 1, order: { created_at: "DESC" } }
      )
      latest.set(automation.id, run ?? null)
    })
  )

  res.json({
    automations: automations.map((automation) => ({
      ...automation,
      running_runs: tally.get(automation.id)?.running_runs ?? 0,
      waiting_runs: tally.get(automation.id)?.waiting_runs ?? 0,
      awaiting_approval: tally.get(automation.id)?.awaiting_approval ?? 0,
      last_run: latest.get(automation.id) ?? null,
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
  const triggers = triggersFromBody(body) ?? []

  const mode: AutomationExecutionMode = body.execution_mode ?? "simple"

  assertValidAutomation({ graph, triggers, execution_mode: mode })

  await checkDependencies(service, graph)
  await assertValidErrorHandler(service, body.error_automation_id)

  const active = body.is_active ?? false
  const scheduled = scheduleTriggers(triggers, active)

  const automation = await service.createAutomations({
    name: body.name,
    description: body.description ?? null,
    is_active: active,
    ...columnsFor(triggers),
    triggers: scheduled.triggers as unknown as Record<string, unknown>,
    error_automation_id: body.error_automation_id ?? null,
    next_run_at: scheduled.next_run_at,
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
