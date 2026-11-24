import { MedusaError } from "@medusajs/framework/utils"
import { recipients } from "../../notify"
import type { NodeDefinition } from "../registry"
import { showNotification } from "./notification-preview"

type ShowNotificationParameters = {
  channel?: string
  to?: string | string[]
  subject?: string
  body?: string
  data?: unknown
}

const given = (value: unknown) => value !== undefined && value !== null && value !== ""

/**
 * Shows a message as a notification would look, without sending anything: a box in the server log and the message in the run.
 * For building and trying an automation before it has recipients, a provider, or a reason to send for real.
 */
export const showNotificationNode: NodeDefinition<ShowNotificationParameters> = {
  type: "show_notification",
  label: "Show notification",
  description:
    "Shows a message as a notification, in the server log and in the run, and sends nothing. Passes its input on, with what was shown as `notification`. Use it to try an automation before it sends for real.",
  parameters: {
    type: "object",
    required: ["to"],
    properties: {
      channel: { type: "string", title: "Channel", default: "email", "x-notification-channel": "preview", description: "How it would be sent, such as email, sms, whatsapp or telegram. Only changes how it is labelled." },
      to: { title: "To", description: "Who it is for: an address, a number or a name, or a list of them." },
      subject: { type: "string", title: "Subject" },
      body: { type: "string", title: "Body", description: "The message. Expressions work here, such as Order {{ $json.display_id }} is on its way." },
      data: { title: "Data", description: "Anything else to show under the message, such as the data a template would be filled with. Leave empty to show nothing more." },
    },
  },
  check: ({ to, subject, body }) => {
    const problems: string[] = []
    if (!given(to)) problems.push("parameters.to: set who it is for")
    if (!given(subject) && !given(body)) problems.push("set a subject or a body: there is nothing to show")
    return problems
  },
  execute: async ({ parameters, input, container, automation, credentials }) => {
    const to = recipients(parameters.to)
    if (!to.length) throw new MedusaError(MedusaError.Types.INVALID_DATA, "show_notification: to is required")
    if (!given(parameters.subject) && !given(parameters.body)) {
      throw new MedusaError(MedusaError.Types.INVALID_DATA, "show_notification: set a subject or a body")
    }
    const channel = parameters.channel?.trim() || "email"
    const extra = given(parameters.data)
      ? `Data: ${typeof parameters.data === "string" ? parameters.data : JSON.stringify(parameters.data, null, 2)}`
      : undefined
    const { notification } = showNotification({
      container, automation, channel, to, subject: parameters.subject, body: parameters.body, extra,
      redact: credentials ? credentials.redact : undefined,
    })
    const base = input && typeof input === "object" && !Array.isArray(input) ? (input as object) : { value: input }
    return {
      output: { ...base, notification },
      logs: [`shown for ${to.join(", ")}${notification.subject ? `: ${notification.subject}` : ""}`],
    }
  },
}
