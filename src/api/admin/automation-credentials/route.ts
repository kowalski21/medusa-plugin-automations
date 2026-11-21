import {
  AuthenticatedMedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import { MedusaError } from "@medusajs/framework/utils"
import AutomationModuleService from "../../../modules/automation/service"
import { AUTOMATION_MODULE } from "../../../types"
import { NAME_PATTERN, checkHosts, checkValues, encryptValues, encryptionReady } from "../../../credentials"
import { AdminCreateCredentialType } from "../automations/validators"
import { cleanHosts, credentialUsers, usageOf, viewOf } from "./helpers"

/** The stored credentials, without their secrets, and which automations use each. */
export const GET = async (req: AuthenticatedMedusaRequest, res: MedusaResponse) => {
  const service: AutomationModuleService = req.scope.resolve(AUTOMATION_MODULE)
  const rows = await service.listAutomationCredentials({}, { order: { name: "ASC" }, take: 1000 })
  const usage = await usageOf(service)
  res.json({
    credentials: rows.map((row) => viewOf(row, credentialUsers(usage, row))),
    encryption_ready: encryptionReady(),
  })
}

export const POST = async (req: AuthenticatedMedusaRequest<AdminCreateCredentialType>, res: MedusaResponse) => {
  const service: AutomationModuleService = req.scope.resolve(AUTOMATION_MODULE)
  const body = req.validatedBody

  const name = body.name.trim()
  if (!NAME_PATTERN.test(name)) {
    throw new MedusaError(MedusaError.Types.INVALID_DATA, "name: use letters, digits, spaces and _ . - (at most 64, starting with a letter or digit)")
  }
  const problems = [...checkValues(body.type, body.values), ...checkHosts(body.allowed_hosts)]
  if (problems.length) throw new MedusaError(MedusaError.Types.INVALID_DATA, problems.join("; "))

  const [existing] = await service.listAutomationCredentials({ name }, { take: 1 })
  if (existing) throw new MedusaError(MedusaError.Types.DUPLICATE_ERROR, `A credential named "${name}" already exists`)

  const row = await service.createAutomationCredentials({
    name,
    type: body.type,
    description: body.description?.trim() || null,
    allowed_hosts: cleanHosts(body.allowed_hosts) as unknown as Record<string, unknown>,
    data: encryptValues(body.values),
  })
  res.status(201).json({ credential: viewOf(row, []) })
}
