import { MedusaError } from "@medusajs/framework/utils"
import { recipients, sendNotifications } from "../../notify"
import type { NodeDefinition } from "../registry"
import { showNotification } from "./notification-preview"
import { normalizePhone, smsLength } from "./sms-text"

type SendSmsParameters = {
  to?: string | string[]
  text?: string
  template?: string
  data?: unknown
  from?: string
  channel?: string
  country_code?: string
  preview_only?: boolean
}

/** A runaway list should not become a thousand texts, each of which costs money. */
const MAX_RECIPIENTS = 100

const COUNTRY_CODE = /^\+?\d{1,4}$/
const isExpression = (value: unknown) => typeof value === "string" && value.startsWith("=")
const given = (value: unknown) => value !== undefined && value !== null && value !== ""

/** The numbers as providers expect them, each once, or a message naming the first one that is not a number. */
function numbersOf(to: unknown, countryCode: string | undefined): { numbers: string[]; bad?: string } {
  const numbers: string[] = []
  for (const entry of recipients(to)) {
    const number = normalizePhone(entry, countryCode)
    if (!number) return { numbers, bad: entry }
    if (!numbers.includes(number)) numbers.push(number)
  }
  return { numbers }
}

/** Sends a text message through Medusa's notification module on the `sms` channel, so it uses whichever provider the shop set up for it. */
export const sendSmsNode: NodeDefinition<SendSmsParameters> = {
  type: "send_sms",
  label: "Send SMS",
  description:
    `Sends a text message through Medusa's notification module, with a provider template or with text written here. Passes its input on, with the notification id as \`notification_id\` and how long the message is as \`sms\`. With Show instead of sending on, it only shows the message. Up to ${MAX_RECIPIENTS} numbers at once.`,
  parameters: {
    type: "object",
    required: ["to"],
    properties: {
      to: { title: "To", description: "A phone number, a comma separated list, or an array. Spaces, dashes and brackets are removed; 00 becomes +." },
      text: { type: "string", title: "Message", description: "The text. Expressions work here, such as Order {{ $json.display_id }} has shipped." },
      template: { type: "string", title: "Template", description: "The template id the notification provider knows, instead of text written here." },
      data: { title: "Data", description: "The data the template is filled with. Defaults to the data this node received." },
      from: { type: "string", title: "Sender", description: "Sender name or number, for providers that take it with the message. Defaults to the provider's own." },
      country_code: { type: "string", title: "Country code", description: "Such as 233. A number with one leading zero then becomes international: 0241234567 is sent as +233241234567. Without it, local numbers are sent as written." },
      channel: { type: "string", title: "Channel", default: "sms", "x-notification-channel": "send", description: "The notification channel, named after the provider that sends on it. Defaults to sms." },
      preview_only: {
        type: "boolean", default: false, title: "Show instead of sending",
        description: "Shows the message in the server log and in the run, with its length, and sends nothing. For trying an automation before it has real recipients.",
      },
    },
  },
  check: ({ to, text, template, country_code }) => {
    const problems: string[] = []
    const badCode = given(country_code) && !isExpression(country_code) && !COUNTRY_CODE.test(String(country_code).trim())
    if (badCode) problems.push("parameters.country_code: use the digits only, such as 233")
    if (!given(to)) problems.push("parameters.to: set who to send to")
    else if (!isExpression(to) && !isExpression(country_code)) {
      const { numbers, bad } = numbersOf(to, badCode ? undefined : country_code)
      if (bad) problems.push(`parameters.to: "${bad}" is not a phone number`)
      else if (!numbers.length) problems.push("parameters.to: set who to send to")
      else if (numbers.length > MAX_RECIPIENTS) problems.push(`parameters.to: at most ${MAX_RECIPIENTS} numbers at once`)
    }
    if (!given(text) && !given(template)) problems.push("set the message, or a template: the node does not know what to send")
    return problems
  },
  execute: async ({ parameters, input, container, run_id, automation, credentials }) => {
    if (given(parameters.country_code) && !COUNTRY_CODE.test(String(parameters.country_code).trim())) {
      throw new MedusaError(MedusaError.Types.INVALID_DATA, "send_sms: country_code must be digits only, such as 233")
    }
    const { numbers, bad } = numbersOf(parameters.to, given(parameters.country_code) ? String(parameters.country_code).trim() : undefined)
    if (bad) throw new MedusaError(MedusaError.Types.INVALID_DATA, `send_sms: "${bad}" is not a phone number`)
    if (!numbers.length) throw new MedusaError(MedusaError.Types.INVALID_DATA, "send_sms: to is required")
    if (numbers.length > MAX_RECIPIENTS) {
      throw new MedusaError(MedusaError.Types.INVALID_DATA, `send_sms: ${numbers.length} numbers is more than the ${MAX_RECIPIENTS} allowed at once`)
    }
    const text = given(parameters.text) ? String(parameters.text) : ""
    if (!text && !given(parameters.template)) {
      throw new MedusaError(MedusaError.Types.INVALID_DATA, "send_sms: set the message, or a template")
    }

    const channel = parameters.channel?.trim() || "sms"
    const length = smsLength(text)
    const sms = text ? { recipients: numbers.length, ...length } : { recipients: numbers.length }
    const data = parameters.data === undefined ? input : parameters.data
    const base = input && typeof input === "object" && !Array.isArray(input) ? (input as object) : { value: input }

    if (parameters.preview_only === true) {
      const extra = [
        parameters.template ? `Template: ${parameters.template}` : "",
        parameters.template && data !== undefined ? `Data: ${typeof data === "string" ? data : JSON.stringify(data, null, 2)}` : "",
        text ? `Length: ${length.characters} characters, ${length.segments} ${length.segments === 1 ? "message" : "messages"} (${length.encoding})` : "",
      ].filter(Boolean).join("\n")
      const { notification } = showNotification({
        container, automation, channel, to: numbers, body: text, extra: extra || undefined,
        redact: credentials ? credentials.redact : undefined,
      })
      return {
        output: { ...base, notification_id: null, previewed: true, notification, sms },
        logs: [`shown, not sent, to ${numbers.join(", ")}`],
      }
    }

    const ids = await sendNotifications(container, {
      to: numbers,
      channel,
      template: parameters.template,
      data,
      from: parameters.from,
      content: text ? { text } : undefined,
      resource_id: run_id ?? automation.id,
      label: "send_sms",
    })
    return {
      output: { ...base, notification_id: ids[0] ?? null, ...(ids.length > 1 ? { notification_ids: ids } : {}), sms },
      logs: [`sent to ${numbers.join(", ")}${text ? `: ${length.characters} characters, ${length.segments} ${length.segments === 1 ? "message" : "messages"}` : ` with template ${parameters.template}`}`],
    }
  },
}
