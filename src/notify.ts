import { MedusaContainer } from "@medusajs/framework/types"
import { MedusaError, Modules } from "@medusajs/framework/utils"

export const EMAIL = /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/

/** An address, a comma or semicolon list, or an array, as a clean list. */
export function recipients(value: unknown): string[] {
  const list = Array.isArray(value) ? value : typeof value === "string" ? value.split(/[,;]/) : []
  return list.map((entry) => String(entry).trim()).filter(Boolean)
}

export type NotifyArgs = {
  to: string[]
  channel?: string
  template?: string
  data?: unknown
  from?: string
  content?: { subject?: string; html?: string; text?: string }
  resource_id: string
  /** Names the node in error messages, such as `send_email`. */
  label: string
}

/**
 * Sends one notification per address through Medusa's notification module and returns their
 * ids. Fails with a message that says what is missing when there is no module or provider.
 */
export async function sendNotifications(container: MedusaContainer, args: NotifyArgs): Promise<string[]> {
  let notifications: any
  try {
    notifications = container.resolve(Modules.NOTIFICATION)
  } catch {
    throw new MedusaError(MedusaError.Types.NOT_FOUND, `${args.label}: the notification module is not available in this application`)
  }

  const channel = args.channel || "email"
  const data = args.data
  const payload = args.to.map((address) => ({
    to: address,
    channel,
    template: args.template || "",
    data: data && typeof data === "object" ? data : { value: data },
    ...(args.from ? { from: args.from } : {}),
    ...(args.content ? { content: args.content } : {}),
    trigger_type: "automation",
    resource_id: args.resource_id,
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
        ? `${args.label}: no notification provider is set up for the "${channel}" channel`
        : `${args.label}: ${message}`
    )
  }
  return (Array.isArray(created) ? created : [created]).map((n: any) => n?.id).filter(Boolean)
}
