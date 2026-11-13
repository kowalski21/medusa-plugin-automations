import {
  defineMiddlewares,
  validateAndTransformBody,
} from "@medusajs/framework/http"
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

export default defineMiddlewares({
  routes: [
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
