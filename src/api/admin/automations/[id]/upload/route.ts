import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { MedusaError } from "@medusajs/framework/utils"
import { PUBLIC_RUN_FIELDS } from "../../public-run"
import AutomationModuleService from "../../../../../modules/automation/service"
import { AUTOMATION_MODULE } from "../../../../../types"
import { startAutomationRun } from "../../../../../durable"
import { MAX_UPLOAD_TOTAL_BYTES, removeUpload, storeUpload, type UploadedFile } from "../../../../../uploads"

/** The node types that take an uploaded file. */
export const RECEIVING_NODES = ["uploaded_file", "uploaded_files", "uploaded_csv", "uploaded_pdf"]

/**
 * Starts an automation with the files a signed-in admin user chose, up to ten, 10 MB each and 50 MB together. They are kept in
 * the File Module and the run's trigger data is `{ file, files, fields }`: `files` lists them, `file` is the first, and `fields`
 * are the form's other text fields. A node that receives files reads them.
 */
export const POST = async (req: AuthenticatedMedusaRequest, res: MedusaResponse) => {
  const service: AutomationModuleService = req.scope.resolve(AUTOMATION_MODULE)
  const automation = await service.retrieveAutomation(req.params.id)
  const uploads = ((req as any).files ?? []) as { originalname: string; mimetype: string; buffer: Buffer }[]
  if (!uploads.length) throw new MedusaError(MedusaError.Types.INVALID_DATA, "Send the files as multipart form data in a field named \"file\"")
  if (uploads.reduce((sum, upload) => sum + upload.buffer.length, 0) > MAX_UPLOAD_TOTAL_BYTES) {
    throw new MedusaError(MedusaError.Types.INVALID_DATA, `The files are larger than ${MAX_UPLOAD_TOTAL_BYTES / 1024 / 1024} MB together`)
  }
  const nodes = ((automation.graph as { nodes?: { type: string }[] } | null)?.nodes ?? [])
  if (!nodes.some((node) => RECEIVING_NODES.includes(node.type))) {
    throw new MedusaError(MedusaError.Types.NOT_ALLOWED, "This automation has no node that receives a file (Uploaded File, Uploaded Files, Uploaded CSV or Excel, or Uploaded PDF)")
  }

  const fields: Record<string, string> = {}
  for (const [key, value] of Object.entries((req.body ?? {}) as Record<string, unknown>)) if (typeof value === "string") fields[key] = value

  const stored: UploadedFile[] = []
  try {
    for (const upload of uploads) stored.push(await storeUpload(req.scope, { filename: upload.originalname, mime_type: upload.mimetype, buffer: upload.buffer }))
    const result = await startAutomationRun({ container: req.scope, automationId: automation.id, trigger: { type: "manual", data: { file: stored[0], files: stored, fields } } })
    const run = await service.retrieveAutomationRun(result.run_id, { select: [...PUBLIC_RUN_FIELDS] })
    res.json({ run, files: stored, file: stored[0] })
  } catch (error) {
    // The run never started, so nothing will read the files.
    await Promise.all(stored.map((file) => removeUpload(req.scope, file.id).catch(() => undefined)))
    throw error
  }
}
