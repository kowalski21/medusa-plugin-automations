import { MedusaError } from "@medusajs/framework/utils"
import { EMAIL, recipients, sendNotifications } from "../../notify"
import { NodeDefinition } from "../registry"
import { showNotification, textOfHtml } from "./notification-preview"

type SendEmailParameters = {
  to?: string | string[]
  idempotency_key?: string
  template?: string
  data?: unknown
  channel?: string
  from?: string
  subject?: string
  html?: string
  text?: string
  preview_only?: boolean
}

const isExpression = (value: unknown) => typeof value === "string" && value.startsWith("=")

/**
 * Sends a message through Medusa's notification module, so it uses whichever
 * provider the shop configured for the channel (SendGrid, Resend, ...).
 */
export const sendEmailNode: NodeDefinition<SendEmailParameters> = {
  type: "send_email",
  label: "Send email",
  description:
    "Sends an email through Medusa's notification module, with a provider template or with a subject and body written here. Passes its input on, with the notification id added as `notification_id`. With Show instead of sending on, it only shows the message.",
  parameters: {
    type: "object",
    required: ["to"],
    properties: {
      to: { description: "The address to send to, or a list of addresses." },
      idempotency_key: { type: "string", description: "Send once per automation and recipient for this key. Use a new key for each distinct message." },
      template: { type: "string", description: "The template id the notification provider knows." },
      data: { description: "The data the template is filled with. Defaults to the data this node received." },
      subject: { type: "string", description: "Subject, for providers that take it with the message." },
      html: { type: "string", description: "HTML body, for providers that take it with the message." },
      text: { type: "string", description: "Plain text body." },
      from: { type: "string", description: "Sender address. Defaults to the provider's own." },
      channel: { type: "string", title: "Channel", default: "email", "x-notification-channel": "send", description: "The notification channel, named after the provider that sends on it. Defaults to email." },
      preview_only: {
        type: "boolean", default: false, title: "Show instead of sending",
        description: "Shows the message in the server log and in the run, and sends nothing. For trying an automation before it has real recipients.",
      },
    },
  },
  check: ({ to, template, subject, html, text }) => {
    const problems: string[] = []
    const given = (v: unknown) => v !== undefined && v !== null && v !== ""
    if (!given(to)) problems.push("parameters.to: set who to send to")
    else if (!isExpression(to)) {
      const bad = recipients(to).filter((address) => !EMAIL.test(address))
      if (!recipients(to).length) problems.push("parameters.to: set who to send to")
      else if (bad.length) problems.push(`parameters.to: "${bad[0]}" is not an email address`)
    }
    if (!given(template) && !given(subject) && !given(html) && !given(text)) {
      problems.push("set a template, or a subject with a body: the node does not know what to send")
    }
    return problems
  },
  execute: async ({ parameters, input, container, run_id, automation, credentials }) => {
    const to = recipients(parameters.to)
    if (!to.length) {
      throw new MedusaError(MedusaError.Types.INVALID_DATA, "send_email: to is required")
    }
    const bad = to.find((address) => !EMAIL.test(address))
    if (bad) {
      throw new MedusaError(MedusaError.Types.INVALID_DATA, `send_email: "${bad}" is not an email address`)
    }
    if (!parameters.template && !parameters.subject && !parameters.html && !parameters.text) {
      throw new MedusaError(MedusaError.Types.INVALID_DATA, "send_email: set a template, or a subject with a body")
    }

    const channel = parameters.channel || "email"
    const base = input && typeof input === "object" && !Array.isArray(input) ? (input as object) : { value: input }
    if (parameters.preview_only === true) {
      const data = parameters.data === undefined ? input : parameters.data
      const body = parameters.text || (parameters.html ? textOfHtml(parameters.html) : "")
      const extra = [
        parameters.template ? `Template: ${parameters.template}` : "",
        parameters.template && data !== undefined ? `Data: ${typeof data === "string" ? data : JSON.stringify(data, null, 2)}` : "",
      ].filter(Boolean).join("\n")
      const { notification } = showNotification({
        container, automation, channel, to, subject: parameters.subject, body, extra: extra || undefined,
        redact: credentials ? credentials.redact : undefined,
      })
      return {
        output: { ...base, notification_id: null, previewed: true, notification },
        logs: [`shown, not sent, to ${to.join(", ")}${parameters.template ? ` with template ${parameters.template}` : ""}`],
      }
    }
    const content =
      parameters.subject || parameters.html || parameters.text
        ? { subject: parameters.subject, html: parameters.html, text: parameters.text }
        : undefined
    const ids = await sendNotifications(container, {
      to,
      channel,
      template: parameters.template,
      data: parameters.data === undefined ? input : parameters.data,
      from: parameters.from,
      content,
      deliveryKey: parameters.idempotency_key ? [automation.id, parameters.idempotency_key] : undefined,
      resource_id: run_id ?? automation.id,
      label: "send_email",
    })

    return {
      output: { ...base, notification_id: ids[0] ?? null, ...(ids.length > 1 ? { notification_ids: ids } : {}) },
      logs: [`sent to ${to.join(", ")}${parameters.template ? ` with template ${parameters.template}` : ""}`],
    }
  },
}
