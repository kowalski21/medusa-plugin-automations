import { checkS3Connection } from "../../../../s3-connection"
import { credentialDefinition, credentialReference } from "../../../../credential-definitions"
import {
  AuthenticatedMedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import { MedusaError } from "@medusajs/framework/utils"
import AutomationModuleService from "../../../../modules/automation/service"
import { AUTOMATION_MODULE } from "../../../../types"
import { CredentialSession, CredentialValues, NAME_PATTERN, checkHosts, checkValues, decryptValues, encryptValues } from "../../../../credentials"
import { AdminUpdateCredentialType } from "../../automations/validators"
import { cleanHosts, credentialUsers, usageOf, viewOf } from "../helpers"

/**
 * Changes a credential. Fields that are left out or empty keep their value, so a secret never has to be
 * sent back to edit something else. References by name prevent renaming.
 */
export const POST = async (req: AuthenticatedMedusaRequest<AdminUpdateCredentialType>, res: MedusaResponse) => {
  const service: AutomationModuleService = req.scope.resolve(AUTOMATION_MODULE)
  const row = await service.retrieveAutomationCredential(req.params.id)
  const body = req.validatedBody
  if (body.check_connection) {
    const account = await new CredentialSession(req.scope).get(credentialReference(row.id))
    res.json({ connection: await checkS3Connection(account, body.check_connection.bucket) })
    return
  }

  const usage = await usageOf(service)
  const usedByName = usage.get(row.name) ?? []

  const patch: Record<string, unknown> = { id: row.id }

  if (body.name !== undefined && body.name.trim() !== row.name) {
    const name = body.name.trim()
    if (!NAME_PATTERN.test(name)) throw new MedusaError(MedusaError.Types.INVALID_DATA, "name: use letters, digits, spaces and _ . - (at most 64, starting with a letter or digit)")
    if (usedByName.length) {
      throw new MedusaError(MedusaError.Types.NOT_ALLOWED, `"${row.name}" is used by ${usedByName.map((a) => a.name).join(", ")}; renaming it would break them`)
    }
    const [clash] = await service.listAutomationCredentials({ name }, { take: 1 })
    if (clash) throw new MedusaError(MedusaError.Types.DUPLICATE_ERROR, `A credential named "${name}" already exists`)
    patch.name = name
  }
  if (body.description !== undefined) patch.description = body.description?.trim() || null
  if (body.allowed_hosts !== undefined) {
    const problems = checkHosts(body.allowed_hosts)
    if (problems.length) throw new MedusaError(MedusaError.Types.INVALID_DATA, problems.join("; "))
    patch.allowed_hosts = cleanHosts(body.allowed_hosts)
  }

  if (body.values) {
    const current: CredentialValues = decryptValues(row.data)
    const next: CredentialValues = { ...current }
    for (const [key, value] of Object.entries(body.values)) {
      if (value === null) {
        const optionalField = credentialDefinition(row.type).fields.some((field) => field.name === key && field.optional)
        if (row.type !== "custom" && !optionalField) throw new MedusaError(MedusaError.Types.INVALID_DATA, `${key}: a ${row.type} credential needs it`)
        delete next[key]
      } else if (value !== "") {
        next[key] = value
      }
    }
    const problems = checkValues(row.type, next)
    if (problems.length) throw new MedusaError(MedusaError.Types.INVALID_DATA, problems.join("; "))
    patch.data = encryptValues(next)
  }

  const updated = await service.updateAutomationCredentials(patch as any)
  res.json({ credential: viewOf(updated, credentialUsers(usage, updated)) })
}

/** Deletes a credential. One that automations use is refused unless `?force=true`; affected nodes may need to select a replacement. */
export const DELETE = async (req: AuthenticatedMedusaRequest, res: MedusaResponse) => {
  const service: AutomationModuleService = req.scope.resolve(AUTOMATION_MODULE)
  const row = await service.retrieveAutomationCredential(req.params.id)
  const usedBy = credentialUsers(await usageOf(service), row)
  if (usedBy.length && req.query.force !== "true") {
    throw new MedusaError(MedusaError.Types.NOT_ALLOWED, `"${row.name}" is used by ${usedBy.map((a) => a.name).join(", ")}. Delete it anyway with force=true`)
  }
  await service.deleteAutomationCredentials(row.id)
  res.json({ id: row.id, deleted: true })
}
