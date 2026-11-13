import { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { MedusaError } from "@medusajs/framework/utils"
import AutomationModuleService from "../../../../modules/automation/service"
import { AUTOMATION_MODULE } from "../../../../types"
import { startAutomationRun } from "../../../../durable"
import { triggersOf } from "../../../../triggers"
import { replyForRun } from "../../../../webhook-response"

/**
 * Public webhook trigger. The token in the URL is the only credential, so
 * the URL must be treated as a secret. Request headers are deliberately not
 * passed to the automation: they would end up in the stored run log.
 */
export const POST = async (req: MedusaRequest, res: MedusaResponse) => {
  const service: AutomationModuleService = req.scope.resolve(AUTOMATION_MODULE)

  const [automation] = await service.listAutomations(
    { webhook_token: req.params.token, is_active: true },
    { select: ["id", "triggers", "trigger_type", "trigger_event"], take: 1 }
  )
  const webhook = automation && triggersOf(automation as any).find((t) => t.type === "webhook")

  if (!automation || !webhook) {
    throw new MedusaError(MedusaError.Types.NOT_FOUND, "Webhook not found")
  }

  const result = await startAutomationRun({
    container: req.scope,
    automationId: automation.id,
    trigger: {
      type: "webhook",
      trigger_id: webhook.id,
      data: { body: req.body ?? null, query: req.query },
    },
  })

  if ((webhook as any).respond === "from_node") {
    const reply = await replyForRun(service, result.run_id)
    for (const [name, value] of Object.entries(reply.headers)) res.setHeader(name, value)
    res.status(reply.status)
    if (typeof reply.body === "string") {
      if (!reply.headers["content-type"]) res.setHeader("content-type", "text/plain; charset=utf-8")
      res.send(reply.body)
    } else {
      res.json(reply.body ?? null)
    }
    return
  }

  res.json({ run_id: result.run_id, status: result.status })
}
