import {
  AuthenticatedMedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import { MedusaError } from "@medusajs/framework/utils"
import {
  checkDefinitions,
  checkSchemaDefinition,
  getDiscoveredDefinitions,
  getWorkflowDetail,
  removeOverride,
  setOverride,
} from "../../../../discovery"
import { AUTOMATION_MODULE } from "../../../../types"
import { AdminUpdateWorkflowOverrideType } from "../validators"

const detailOrThrow = (id: string) => {
  const workflow = getWorkflowDetail(id)
  if (!workflow) {
    throw new MedusaError(
      MedusaError.Types.NOT_FOUND,
      `Workflow "${id}" is not registered`
    )
  }
  return workflow
}

/**
 * One workflow with its effective input and output as JSON Schema, what was
 * discovered (`discovered`) and what was changed (`override`).
 */
export const GET = async (
  req: AuthenticatedMedusaRequest,
  res: MedusaResponse
) => {
  res.json({ workflow: detailOrThrow(req.params.id) })
}

/**
 * Changes how a workflow is shown and which input it is checked against.
 * `input` replaces the discovered input schema as a whole: start from the
 * `discovered.input` of the GET response. Fields left out are kept, `null`
 * clears one.
 */
export const POST = async (
  req: AuthenticatedMedusaRequest<AdminUpdateWorkflowOverrideType>,
  res: MedusaResponse
) => {
  const { id } = req.params
  detailOrThrow(id)

  const service: any = req.scope.resolve(AUTOMATION_MODULE)
  const [existing] = await service.listAutomationWorkflowOverrides({ workflow_id: id })

  const next = {
    input: existing?.input ?? null,
    output: existing?.output ?? null,
    definitions: existing?.definitions ?? null,
    ...req.validatedBody,
  }

  // an edited schema may only refer to types that exist
  const definitions = { ...getDiscoveredDefinitions(), ...(next.definitions ?? {}) }
  const problems = [
    ...(next.definitions ? checkDefinitions(next.definitions as any) : []),
    ...(next.input ? checkSchemaDefinition(next.input, definitions, "input") : []),
    ...(next.output ? checkSchemaDefinition(next.output, definitions, "output") : []),
  ]
  if (problems.length) {
    throw new MedusaError(MedusaError.Types.INVALID_DATA, problems.join("; "))
  }

  const saved = existing
    ? await service.updateAutomationWorkflowOverrides({ id: existing.id, ...req.validatedBody })
    : await service.createAutomationWorkflowOverrides({ workflow_id: id, ...req.validatedBody })
  setOverride(saved)

  res.json({ workflow: detailOrThrow(id) })
}

/** Goes back to what was discovered. */
export const DELETE = async (
  req: AuthenticatedMedusaRequest,
  res: MedusaResponse
) => {
  const { id } = req.params
  detailOrThrow(id)

  const service: any = req.scope.resolve(AUTOMATION_MODULE)
  const rows = await service.listAutomationWorkflowOverrides({ workflow_id: id })
  if (rows.length) {
    await service.deleteAutomationWorkflowOverrides(rows.map((row: any) => row.id))
  }
  removeOverride(id)

  res.json({ workflow: detailOrThrow(id) })
}
