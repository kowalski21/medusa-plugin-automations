import { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { MedusaError } from "@medusajs/framework/utils"
import AutomationModuleService from "../../../../modules/automation/service"
import { AUTOMATION_MODULE } from "../../../../types"
import { startAutomationRun } from "../../../../durable"

/**
 * Public webhook trigger. The token in the URL is the only credential, so
 * the URL must be treated as a secret. Request headers are deliberately not
 * passed to the automation: they would end up in the stored run log.
 */
export const POST = async (req: MedusaRequest, res: MedusaResponse) => {
  const service: AutomationModuleService = req.scope.resolve(AUTOMATION_MODULE)

  const [automation] = await service.listAutomations(
    {
      webhook_token: req.params.token,
      trigger_type: "webhook",
      is_active: true,
    },
    { select: ["id"], take: 1 }
  )

  if (!automation) {
    throw new MedusaError(MedusaError.Types.NOT_FOUND, "Webhook not found")
  }

  const result = await startAutomationRun({
    container: req.scope,
    automationId: automation.id,
    trigger: {
      type: "webhook",
      data: { body: req.body ?? null, query: req.query },
    },
  })

  res.json({ run_id: result.run_id, status: result.status })
}
