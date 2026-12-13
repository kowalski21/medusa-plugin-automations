import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { MedusaError } from "@medusajs/framework/utils"
import AutomationModuleService from "../../../../../../../modules/automation/service"
import { runSingleNode } from "../../../../../../../runner/run-single-node"
import { AUTOMATION_MODULE, AutomationGraph, AutomationNode } from "../../../../../../../types"
import { MAX_UPLOAD_TOTAL_BYTES, removeUpload, storeUpload, type UploadedFile } from "../../../../../../../uploads"
import { RECEIVING_NODES } from "../../../upload/route"

/**
 * Tries a node that receives files on its own, with the files chosen in the editor: the same as running the node alone, except that
 * it sees these files as the ones its run was started with. The settings in the form (`type`, and `parameters` as JSON) replace the
 * saved ones. The files are removed again afterwards, and nothing is recorded in the run history.
 */
export const POST = async (req: AuthenticatedMedusaRequest, res: MedusaResponse) => {
  const service: AutomationModuleService = req.scope.resolve(AUTOMATION_MODULE)
  const automation = await service.retrieveAutomation(req.params.id)
  const graph = automation.graph as AutomationGraph
  const body = (req.body ?? {}) as Record<string, unknown>

  const saved = graph.nodes.find((n) => n.id === req.params.nodeId)
  const type = saved?.type ?? (typeof body.type === "string" ? body.type : undefined)
  if (!type) throw new MedusaError(MedusaError.Types.NOT_FOUND, "Node not found: save the automation or send its type")
  if (!RECEIVING_NODES.includes(type)) throw new MedusaError(MedusaError.Types.NOT_ALLOWED, "Only a node that receives files can be tried with files")

  let parameters = saved?.parameters
  if (typeof body.parameters === "string" && body.parameters) {
    try {
      const parsed = JSON.parse(body.parameters)
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) parameters = parsed
      else throw new Error("not an object")
    } catch {
      throw new MedusaError(MedusaError.Types.INVALID_DATA, "parameters must be a JSON object")
    }
  }

  const uploads = ((req as any).files ?? []) as { originalname: string; mimetype: string; buffer: Buffer }[]
  if (!uploads.length) throw new MedusaError(MedusaError.Types.INVALID_DATA, "Choose at least one file")
  if (uploads.reduce((sum, upload) => sum + upload.buffer.length, 0) > MAX_UPLOAD_TOTAL_BYTES) {
    throw new MedusaError(MedusaError.Types.INVALID_DATA, `The files are larger than ${MAX_UPLOAD_TOTAL_BYTES / 1024 / 1024} MB together`)
  }

  const node: AutomationNode = { id: req.params.nodeId, name: saved?.name ?? req.params.nodeId, type, parameters }
  const stored: UploadedFile[] = []
  let result
  try {
    for (const upload of uploads) stored.push(await storeUpload(req.scope, { filename: upload.originalname, mime_type: upload.mimetype, buffer: upload.buffer }))
    result = await runSingleNode({
      graph,
      node,
      automation: { id: automation.id, name: automation.name, variables: automation.variables as any },
      container: req.scope,
      actorId: req.auth_context?.actor_id,
      lastRun: null,
      trigger: { type: "manual", data: { file: stored[0], files: stored, fields: {} } },
    })
  } finally {
    // a trial leaves nothing behind, and this is done before the answer goes out
    await Promise.all(stored.map((file) => removeUpload(req.scope, file.id).catch(() => undefined)))
  }
  res.json({ ...result, files: stored })
}
