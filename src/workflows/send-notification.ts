import { sendNotificationsStep, type SendNotificationsStepInput } from "@medusajs/medusa/core-flows"
import { createWorkflow, WorkflowResponse } from "@medusajs/framework/workflows-sdk"

/** Keep delivery inside Medusa so the configured provider handles each channel. */
export const sendNotificationWorkflow = createWorkflow(
  "automation-send-notification",
  function (input: { notifications: SendNotificationsStepInput }) {
    return new WorkflowResponse(sendNotificationsStep(input.notifications))
  }
)
