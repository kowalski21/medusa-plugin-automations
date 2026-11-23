import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { MedusaError } from "@medusajs/framework/utils"
import { PUBLIC_RUN_FIELDS } from "../../public-run"
import AutomationModuleService from "../../../../../modules/automation/service"
import { AUTOMATION_MODULE } from "../../../../../types"
import { startAutomationRun } from "../../../../../durable"
import { removeUpload, storeUpload } from "../../../../../uploads"

/** The node types that take the uploaded file. */
export const RECEIVING_NODES = ["uploaded_file", "uploaded_csv"]

/**
 * Starts an automation with a file a signed-in admin user chose. The file is kept in the File Module and the run's
 * trigger data is `{ file: { id, filename, mime_type, size_bytes }, fields }`, where `fields` are the form's other
 * text fields. A node of type Uploaded File or Uploaded CSV reads it.
 */
export const POST = async (req: AuthenticatedMedusaRequest, res: MedusaResponse) => {
  const service: AutomationModuleService = req.scope.resolve(AUTOMATION_MODULE)
  const automation = await service.retrieveAutomation(req.params.id)
  const file = (req as any).file as { originalname: string; mimetype: string; buffer: Buffer } | undefined
  if (!file) throw new MedusaError(MedusaError.Types.INVALID_DATA, "Send the file as multipart form data in a field named \"file\"")
  const nodes = ((automation.graph as { nodes?: { type: string }[] } | null)?.nodes ?? [])
  if (!nodes.some((node) => RECEIVING_NODES.includes(node.type))) {
    throw new MedusaError(MedusaError.Types.NOT_ALLOWED, "This automation has no Uploaded File or Uploaded CSV node to receive a file")
  }

  const fields: Record<string, string> = {}
  for (const [key, value] of Object.entries((req.body ?? {}) as Record<string, unknown>)) if (typeof value === "string") fields[key] = value

  const stored = await storeUpload(req.scope, { filename: file.originalname, mime_type: file.mimetype, buffer: file.buffer })
  try {
    const result = await startAutomationRun({ container: req.scope, automationId: automation.id, trigger: { type: "manual", data: { file: stored, fields } } })
    const run = await service.retrieveAutomationRun(result.run_id, { select: [...PUBLIC_RUN_FIELDS] })
    res.json({ run, file: stored })
  } catch (error) {
    // The run never started, so nothing will read the file.
    await removeUpload(req.scope, stored.id).catch(() => undefined)
    throw error
  }
}
