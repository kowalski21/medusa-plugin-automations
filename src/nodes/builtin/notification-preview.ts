import { randomBytes } from "node:crypto"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import type { MedusaContainer } from "@medusajs/framework/types"

/** What a shown notification is, as the node outputs it. */
export type NotificationPreview = {
  id: string
  channel: string
  to: string[]
  subject: string | null
  body: string
  shown_at: string
}

const MAX_CHARS = 10_000
const WIDTH = 60
const ICONS: Record<string, string> = { email: "📧", sms: "📱", whatsapp: "💬", telegram: "✈️" }

const clip = (text: string) => (text.length > MAX_CHARS ? `${text.slice(0, MAX_CHARS)}… (${text.length - MAX_CHARS} more characters)` : text)

/** A readable body from HTML: tags dropped, entities for the common cases decoded, white space tidied. */
export function textOfHtml(html: string): string {
  return html
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, "")
    .replace(/<br\s*\/?>|<\/(p|div|h[1-6]|li|tr)>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n")
    .trim()
}

/** The message as a box, the way a console notification provider prints it. */
export function formatNotificationBox(notification: Pick<NotificationPreview, "channel" | "to" | "subject" | "body">, extra?: string): string {
  const divider = "═".repeat(WIDTH)
  const lines = [
    "",
    divider,
    `${ICONS[notification.channel] ?? "🔔"} NOTIFICATION [${notification.channel.toUpperCase()}]`,
    "─".repeat(WIDTH),
    `To: ${notification.to.join(", ")}`,
  ]
  if (notification.subject) lines.push(`Subject: ${notification.subject}`)
  if (notification.body) lines.push(`Body: ${notification.body}`)
  if (extra) lines.push(extra)
  lines.push(divider, "")
  return lines.join("\n")
}

export type ShowArgs = {
  container: MedusaContainer
  /** Takes saved secrets out of what is printed. */
  redact?: <T>(value: T) => T
  automation: { name: string }
  channel: string
  to: string[]
  subject?: string
  body?: string
  /** Printed under the body, such as the data a template is filled with. */
  extra?: string
}

/** Prints a notification to the server log instead of sending it, and returns what to put in the node's output. */
export function showNotification({ container, redact, automation, channel, to, subject, body, extra }: ShowArgs): { notification: NotificationPreview; line: string } {
  const notification: NotificationPreview = {
    id: `preview_${randomBytes(6).toString("hex")}`,
    channel,
    to,
    subject: subject?.trim() ? clip(subject) : null,
    body: clip(body ?? ""),
    shown_at: new Date().toISOString(),
  }
  const safe = redact ?? (<T,>(value: T) => value)
  const box = safe(formatNotificationBox(notification, extra ? clip(extra) : undefined))
  const line = `[automation "${automation.name}"]${box}`
  try {
    container.resolve(ContainerRegistrationKeys.LOGGER).info(line)
  } catch {
    console.log(line)
  }
  return { notification: safe(notification), line: box }
}
