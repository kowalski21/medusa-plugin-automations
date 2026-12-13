import {
  defineMiddlewares,
  validateAndTransformBody,
} from "@medusajs/framework/http"
import { MedusaError } from "@medusajs/framework/utils"
import multer from "multer"
import { MAX_UPLOAD_BYTES, MAX_UPLOAD_FILES } from "../uploads"
import { AdminUpdateWorkflowOverride } from "./admin/automation-workflows/validators"
import {
  AdminBulkRuns,
  AdminCreateAutomation,
  AdminCreateCredential,
  AdminUpdateCredential,
  AdminDecideApproval,
  AdminRunAutomation,
  AdminRunNode,
  AdminUpdateAutomation,
} from "./admin/automations/validators"

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_UPLOAD_BYTES, files: MAX_UPLOAD_FILES, fields: 20, fieldSize: 100_000 } })

const single = upload.array("file", MAX_UPLOAD_FILES)
/** Reads the uploaded files, and turns a refusal (too big, too many parts) into a plain 400. */
const receiveFile = (req: any, res: any, next: (error?: unknown) => void) =>
  single(req, res, (error?: any) =>
    next(error ? new MedusaError(MedusaError.Types.INVALID_DATA, error.code === "LIMIT_FILE_SIZE" ? `A file is larger than ${MAX_UPLOAD_BYTES / 1024 / 1024} MB` : error.code === "LIMIT_FILE_COUNT" || error.code === "LIMIT_UNEXPECTED_FILE" ? `Send at most ${MAX_UPLOAD_FILES} files, all in the field "file"` : `The upload was refused: ${error.message}`) : undefined)
  )

export default defineMiddlewares({
  routes: [
    {
      method: ["POST"],
      matcher: "/admin/automations/:id/upload",
      middlewares: [receiveFile],
    },
    {
      method: ["POST"],
      matcher: "/admin/automations/:id/nodes/:nodeId/upload",
      middlewares: [receiveFile],
    },
    {
      method: ["POST"],
      matcher: "/admin/automations",
      middlewares: [validateAndTransformBody(AdminCreateAutomation)],
    },
    {
      method: ["POST"],
      matcher: "/admin/automations/:id",
      middlewares: [validateAndTransformBody(AdminUpdateAutomation)],
    },
    {
      method: ["POST"],
      matcher: "/admin/automation-workflows/:id",
      middlewares: [validateAndTransformBody(AdminUpdateWorkflowOverride)],
    },
    {
      method: ["POST"],
      matcher: "/admin/automations/:id/run",
      middlewares: [validateAndTransformBody(AdminRunAutomation)],
    },
    {
      method: ["POST"],
      matcher: "/admin/automations/:id/nodes/:nodeId/validate",
      middlewares: [validateAndTransformBody(AdminRunNode)],
    },
    {
      method: ["POST"],
      matcher: "/admin/automations/:id/nodes/:nodeId/run",
      middlewares: [validateAndTransformBody(AdminRunNode)],
    },
    {
      method: ["POST"],
      matcher: "/admin/automation-credentials",
      middlewares: [validateAndTransformBody(AdminCreateCredential)],
    },
    {
      method: ["POST"],
      matcher: "/admin/automation-credentials/:id",
      middlewares: [validateAndTransformBody(AdminUpdateCredential)],
    },
    {
      method: ["POST"],
      matcher: "/admin/automation-runs/bulk",
      middlewares: [validateAndTransformBody(AdminBulkRuns)],
    },
    {
      method: ["POST"],
      matcher: "/admin/automations/:id/runs/:runId/approval",
      middlewares: [validateAndTransformBody(AdminDecideApproval)],
    },
  ],
})
