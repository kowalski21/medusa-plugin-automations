import { MedusaError, Modules } from "@medusajs/framework/utils"
import { NodeDefinition } from "../registry"

type SendEmailParameters = {
  to?: string | string[]
  template?: string
  data?: unknown
  channel?: string
  from?: string
  subject?: string
  html?: string
  text?: string
}

const isExpression = (value: unknown) => typeof value === "string" && value.startsWith("=")
const EMAIL = /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/

function recipients(value: unknown): string[] {
  const list = Array.isArray(value) ? value : typeof value === "string" ? value.split(/[,;]/) : []
  return list.map((entry) => String(entry).trim()).filter(Boolean)
}

/**
 * Sends a message through Medusa's notification module, so it uses whichever
 * provider the shop configured for the channel (SendGrid, Resend, ...).
 */
export const sendEmailNode: NodeDefinition<SendEmailParameters> = {
  type: "send_email",
  label: "Send email",
  description:
    "Sends an email through Medusa's notification module, with a provider template or with a subject and body written here. Passes its input on, with the notification id added as `notification_id`.",
  parameters: {
    type: "object",
    required: ["to"],
    properties: {
      to: { description: "The address to send to, or a list of addresses." },
      template: { type: "string", description: "The template id the notification provider knows." },
      data: { description: "The data the template is filled with. Defaults to the data this node received." },
      subject: { type: "string", description: "Subject, for providers that take it with the message." },
      html: { type: "string", description: "HTML body, for providers that take it with the message." },
      text: { type: "string", description: "Plain text body." },
      from: { type: "string", description: "Sender address. Defaults to the provider's own." },
      channel: { type: "string", description: "The notification channel. Defaults to email." },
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
  execute: async ({ parameters, input, container, run_id, automation }) => {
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

    let notifications: any
    try {
      notifications = container.resolve(Modules.NOTIFICATION)
    } catch {
      throw new MedusaError(
        MedusaError.Types.NOT_FOUND,
        "send_email: the notification module is not available in this application"
      )
    }

    const channel = parameters.channel || "email"
    const content =
      parameters.subject || parameters.html || parameters.text
        ? { subject: parameters.subject, html: parameters.html, text: parameters.text }
        : undefined
    const data = parameters.data === undefined ? input : parameters.data
    const payload = to.map((address) => ({
      to: address,
      channel,
      template: parameters.template || "",
      data: data && typeof data === "object" ? data : { value: data },
      ...(parameters.from ? { from: parameters.from } : {}),
      ...(content ? { content } : {}),
      trigger_type: "automation",
      resource_id: run_id ?? automation.id,
      resource_type: "automation_run",
    }))

    let created: any
    try {
      created = await notifications.createNotifications(payload)
    } catch (error: any) {
      const message = String(error?.message ?? error)
      throw new MedusaError(
        MedusaError.Types.UNEXPECTED_STATE,
        /provider/i.test(message) && /channel/i.test(message)
          ? `send_email: no notification provider is set up for the "${channel}" channel`
          : `send_email: ${message}`
      )
    }

    const ids = (Array.isArray(created) ? created : [created]).map((n: any) => n?.id).filter(Boolean)
    const base = input && typeof input === "object" && !Array.isArray(input) ? (input as object) : { value: input }
    return {
      output: { ...base, notification_id: ids[0] ?? null, ...(ids.length > 1 ? { notification_ids: ids } : {}) },
      logs: [`sent to ${to.join(", ")}${parameters.template ? ` with template ${parameters.template}` : ""}`],
    }
  },
}
