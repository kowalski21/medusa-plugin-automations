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
} from "../../../../types"
import { assertValidAutomation, assertValidErrorHandler, triggersFromBody } from "../helpers"
import { scheduleTriggers } from "../../../../scheduling/cron"
import { columnsFor, triggersOf } from "../../../../triggers"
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

  const nextActive = body.is_active ?? existing.is_active
  const existingTriggers = triggersOf(existing as any)
  const requested = triggersFromBody(body, existing as any)
  const nextTriggers = requested ?? existingTriggers

  // validate the automation as it will be after the update
  assertValidAutomation({ graph: nextGraph, triggers: nextTriggers, execution_mode: nextMode })

  await assertValidErrorHandler(service, body.error_automation_id, existing.id)

  // Fields missing from the request are left out entirely: passing them as
  // `undefined` makes the ORM reject the update. The trigger fields are worked
  // out below, from the whole list.
  const TRIGGER_FIELDS = ["triggers", "trigger_type", "trigger_event", "trigger_cron", "trigger_timezone"]
  const changes = Object.fromEntries(
    Object.entries(body).filter(([key, value]) => value !== undefined && !TRIGGER_FIELDS.includes(key))
  )

  // The schedules are recalculated when the triggers or the active state change; otherwise
  // the stored times stand, so saving a graph edit never skips or repeats a tick. A cron
  // trigger that keeps its schedule keeps its time even when others change.
  const triggersChanged = requested !== undefined || nextActive !== existing.is_active
  const scheduled = triggersChanged
    ? scheduleTriggers(nextTriggers, nextActive, existingTriggers)
    : { triggers: existingTriggers, next_run_at: existing.next_run_at }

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
    ...(triggersChanged
      ? { ...columnsFor(scheduled.triggers), triggers: scheduled.triggers as unknown as Record<string, unknown> }
      : {}),
    next_run_at: scheduled.next_run_at,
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
