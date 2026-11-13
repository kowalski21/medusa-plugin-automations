import { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { MedusaError } from "@medusajs/framework/utils"
import AutomationModuleService from "../../../../modules/automation/service"
import { AUTOMATION_MODULE } from "../../../../types"
import { triggersOf } from "../../../../triggers"
import { captureCall } from "../../../../webhook-test"

/**
 * The test webhook URL. It does nothing until someone presses "Listen for a
 * test call" in the editor; then the first call is captured (not run) so its
 * payload can be used to build the automation, and the URL goes quiet again.
 * Works whether or not the automation is active.
 */
export const POST = async (req: MedusaRequest, res: MedusaResponse) => {
  const service: AutomationModuleService = req.scope.resolve(AUTOMATION_MODULE)

  const [automation] = await service.listAutomations(
    { webhook_token: req.params.token },
    { select: ["id", "triggers", "trigger_type", "trigger_event"], take: 1 }
  )
  const hasWebhook = automation && triggersOf(automation as any).some((t) => t.type === "webhook")

  const captured =
    hasWebhook &&
    (await captureCall(req.scope, automation.id, {
      body: req.body ?? null,
      query: req.query as Record<string, unknown>,
      received_at: new Date().toISOString(),
    }))

  if (!captured) {
    throw new MedusaError(
      MedusaError.Types.NOT_FOUND,
      "Nothing is listening on this test URL. Press “Listen for a test call” in the automation first"
    )
  }

  res.json({ captured: true })
}
