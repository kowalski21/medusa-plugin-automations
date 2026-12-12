import { MedusaError } from "@medusajs/framework/utils"
import { recipients } from "../../notify"
import type { NodeDefinition } from "../registry"
import { showNotification, textOfHtml } from "./notification-preview"

type Parameters = {
  channel?: string
  to?: string | string[]
  from?: string
  template?: string
  subject?: string
  text?: string
  html?: string
  data?: Record<string, unknown>
  provider_data?: Record<string, unknown>
  receiver_id?: string
  preview_only?: boolean
}

const clean = (v: unknown) => typeof v === "string" ? v.trim() : ""
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v)
function addresses(to: unknown) {
  return [...new Set(recipients(Array.isArray(to) ? to.filter(v => typeof v === "string") : to))]
}
function validate(p: Parameters, runtime: boolean) {
  const errors: string[] = []
  const channel = clean(p.channel)
  const dynamic = !runtime && channel.startsWith("=")
  if (!channel) errors.push("parameters.channel: choose a notification channel")
  const to = addresses(p.to)
  if (!dynamic && channel !== "feed" && !to.length) errors.push("parameters.to: enter a recipient")
  if (to.length > 100) errors.push("parameters.to: at most 100 recipients")
  if (channel === "feed" && to.length > 1) errors.push("parameters.to: use at most one feed recipient")
  for (const key of ["data", "provider_data"] as const) {
    const v = p[key]
    if (v != null && !object(v) && (runtime || !clean(v).startsWith("="))) errors.push("parameters." + key + ": use a JSON object")
  }
  if (channel === "feed") {
    if (!clean(p.subject) && !clean(p.data?.title) && (runtime || !clean(p.data).startsWith("="))) {
      errors.push("parameters.subject: enter a feed title or set data.title")
    }
  } else if (![p.template, p.subject, p.text, p.html].some(clean) && !(dynamic && p.data)) {
    errors.push("Set a template or enter message content")
  }
  return errors
}

export const sendNotificationNode: NodeDefinition<Parameters> = {
  type: "send_notification",
  label: "Send Notification",
  description: "Send through a configured Medusa notification channel, or preview the message without delivery.",
  parameters: {
    type: "object",
    required: ["channel"],
    properties: {
      channel: { type: "string", title: "Channel", "x-notification-channel": "send", description: "Choose a channel and its configured provider." },
      to: { type: "string", "x-show-default": true, title: "To", description: "Recipient address, number or provider ID. Separate multiple recipients with commas. Leave blank for the shared Admin feed." },
      subject: { type: "string", "x-show-default": true, title: "Subject or feed title" },
      text: { type: "string", "x-show-default": true, title: "Message", description: "Plain text or the description shown in the Admin feed." },
      html: { type: "string", title: "HTML", description: "For channels that support HTML." },
      template: { type: "string", description: "Provider template ID. The Admin feed uses admin-ui by default." },
      data: { description: "Template data as JSON. Defaults to the input when a provider template is specified." },
      provider_data: { description: "Optional channel-specific JSON passed to the provider." },
      from: { type: "string", title: "From" },
      receiver_id: { type: "string", title: "Receiver ID", description: "Optional Medusa user ID for the notification." },
      preview_only: { type: "boolean", default: false, "x-show-default": true, title: "Show instead of sending", description: "Preview the resolved message in the run and server log. No provider is called." },
    },
  },
  check: (p) => validate(p, false),
  execute: async ({ parameters: p, input, automation, credentials, container, run_id }) => {
    const errors = validate(p, true)
    if (errors.length) throw new MedusaError(MedusaError.Types.INVALID_DATA, errors.join("; "))
    if (p.preview_only != null && typeof p.preview_only !== "boolean") {
      throw new MedusaError(MedusaError.Types.INVALID_DATA, "Show instead of sending must be a boolean")
    }
    const channel = clean(p.channel)
    const feed = channel === "feed"
    const to = addresses(p.to)
    if (feed && !to.length) to.push("")
    const base = object(input) ? input : { value: input }
    const template = clean(p.template) || (feed ? "admin-ui" : "")
    const subject = clean(p.subject) || (feed ? clean(p.data?.title) : "")
    const text = clean(p.text) || (feed ? clean(p.data?.description) || textOfHtml(p.html || "") : "")
    const data = feed ? { ...p.data, title: subject, description: text } : p.data ?? (template ? base : {})
    if (p.preview_only === true) {
      const { notification } = showNotification({
        automation, container, channel, to: to.map(v => v || "Admin feed"), subject,
        body: text || textOfHtml(p.html || "") || "Template: " + template,
        redact: credentials?.redact,
      })
      // Nothing was sent: clear IDs an earlier send node left in the input.
      return { output: { ...base, channel, notification_id: null, notification_ids: [], previewed: true, notification } }
    }

    const { sendNotificationWorkflow } = require("../../workflows/send-notification") as typeof import("../../workflows/send-notification")
    const notifications = to.map(address => ({
      to: address, channel, template, data, from: p.from, receiver_id: p.receiver_id,
      provider_data: p.provider_data, trigger_type: "automation", resource_type: "automation_run",
      resource_id: run_id ?? automation.id,
      content: !feed && (subject || text || p.html) ? { subject, text, html: p.html } : undefined,
    }))
    const { result } = await sendNotificationWorkflow(container).run({ input: { notifications } })
    if (result.length !== to.length || result.some(n => !n.id || n.status === "failure")) {
      throw new Error("Notification delivery failed or is incomplete. Check the provider before retrying.")
    }
    const ids = result.map(n => n.id)
    return { output: { ...base, channel, notification_id: ids[0], notification_ids: ids, previewed: false } }
  },
}
