import {
  AuthenticatedMedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import AutomationModuleService from "../../../../modules/automation/service"
import { activateDurableVersion } from "../../../../durable"
import {
  AUTOMATION_MODULE,
  AutomationExecutionMode,
  AutomationGraph,
  AutomationTriggerType,
} from "../../../../types"
import { assertValidAutomation, assertValidErrorHandler } from "../helpers"
import { scheduleFor } from "../../../../scheduling/cron"
import { AdminUpdateAutomationType } from "../validators"

const canonicalJson = (value: unknown): string =>
  JSON.stringify(value, (_key, v) =>
    v && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(
          Object.entries(v)
            .filter(([, x]) => x !== undefined)
            .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        )
      : v
  )

export const GET = async (
  req: AuthenticatedMedusaRequest,
  res: MedusaResponse
) => {
  const service: AutomationModuleService = req.scope.resolve(AUTOMATION_MODULE)
  const automation = await service.retrieveAutomation(req.params.id)

  res.json({ automation })
}

export const POST = async (
  req: AuthenticatedMedusaRequest<AdminUpdateAutomationType>,
  res: MedusaResponse
) => {
  const service: AutomationModuleService = req.scope.resolve(AUTOMATION_MODULE)
  const body = req.validatedBody
  const existing = await service.retrieveAutomation(req.params.id)

  const nextMode = (body.execution_mode ??
    existing.execution_mode) as AutomationExecutionMode
  const nextGraph = (body.graph ?? existing.graph) as unknown as AutomationGraph

  const nextTriggerType = (body.trigger_type ??
    existing.trigger_type) as AutomationTriggerType
  const nextCron =
    body.trigger_cron === undefined ? existing.trigger_cron : body.trigger_cron
  const nextTimezone =
    body.trigger_timezone === undefined ? existing.trigger_timezone : body.trigger_timezone
  const nextActive = body.is_active ?? existing.is_active

  // validate the automation as it will be after the update
  assertValidAutomation({
    trigger_cron: nextCron,
    trigger_timezone: nextTimezone,
    graph: nextGraph,
    execution_mode: nextMode,
    trigger_type: (body.trigger_type ??
      existing.trigger_type) as AutomationTriggerType,
    trigger_event:
      body.trigger_event === undefined
        ? existing.trigger_event
        : body.trigger_event,
  })

  await assertValidErrorHandler(service, body.error_automation_id, existing.id)

  // Fields missing from the request are left out entirely: passing them as
  // `undefined` makes the ORM reject the update.
  const changes = Object.fromEntries(
    Object.entries(body).filter(([, value]) => value !== undefined)
  )

  // The schedule is recalculated when anything it depends on changes; otherwise
  // the stored next time stands, so saving a graph edit never skips or repeats a tick.
  const scheduleChanged =
    nextTriggerType !== existing.trigger_type ||
    nextCron !== existing.trigger_cron ||
    (nextTimezone ?? null) !== (existing.trigger_timezone ?? null) ||
    nextActive !== existing.is_active
  const nextRunAt = scheduleChanged
    ? scheduleFor({
        is_active: nextActive,
        trigger_type: nextTriggerType,
        trigger_cron: nextCron,
        trigger_timezone: nextTimezone,
      })
    : existing.next_run_at
  const isCron = nextTriggerType === "cron"

  // A new graph or mode is saved as a new version. Durable versions are
  // compiled on every process first, so the switch cannot strand a run.
  // (compared by meaning: the database stores JSON with its own key order)
  const graphChanged =
    body.graph !== undefined &&
    canonicalJson(body.graph) !== canonicalJson(existing.graph)
  const modeChanged = nextMode !== existing.execution_mode
  let version = existing.version

  if (graphChanged || modeChanged) {
    version = existing.version + 1

    await service.createAutomationVersions({
      automation_id: existing.id,
      version,
      graph: nextGraph as unknown as Record<string, unknown>,
    })

    if (nextMode === "durable") {
      try {
        await activateDurableVersion(service, existing.id, version)
      } catch (error) {
        await service.deleteAutomationVersions({
          automation_id: existing.id,
          version,
        })
        throw error
      }
    }
  }

  const automation = await service.updateAutomations({
    id: existing.id,
    ...changes,
    trigger_cron: isCron ? nextCron?.trim() ?? null : null,
    trigger_timezone: isCron ? nextTimezone ?? null : null,
    next_run_at: nextRunAt,
    version,
  })

  service.clearEventTriggerCache()

  res.json({ automation })
}

export const DELETE = async (
  req: AuthenticatedMedusaRequest,
  res: MedusaResponse
) => {
  const service: AutomationModuleService = req.scope.resolve(AUTOMATION_MODULE)

  await service.softDeleteAutomations([req.params.id])
  service.clearEventTriggerCache()

  res.json({ id: req.params.id, object: "automation", deleted: true })
}
