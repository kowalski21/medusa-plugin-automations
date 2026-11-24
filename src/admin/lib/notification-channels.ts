import type { NotificationChannel } from "../../notification-channels"

export type ChannelChoice = { value: string; label: string; disabled?: boolean }

/** Channels a preview may use even when nothing is set up for them, because it sends nothing. */
export const PREVIEW_CHANNELS = ["email", "sms", "whatsapp", "telegram"]

/**
 * What the channel setting offers. A node that sends offers the channels with a provider set up, named after their providers.
 * A node that only shows a message also offers the usual channels. A value that is no longer offered stays in the list, so the
 * setting does not look empty: disabled when a send could not work with it.
 */
export function channelChoices(channels: NotificationChannel[], mode: "send" | "preview", current?: string): ChannelChoice[] {
  const choices: ChannelChoice[] = channels.map(({ channel, providers }) => {
    const usable = providers.filter((p) => p.is_enabled)
    return usable.length
      ? { value: channel, label: `${channel} · ${usable.map((p) => p.name).join(", ")}` }
      : { value: channel, label: `${channel} · ${providers.map((p) => p.name).join(", ")} (disabled)`, disabled: true }
  })
  if (mode === "preview") {
    for (const channel of PREVIEW_CHANNELS) {
      if (!choices.some((c) => c.value === channel)) choices.push({ value: channel, label: `${channel} · preview only` })
    }
  }
  const value = current?.trim()
  if (value && !choices.some((c) => c.value === value)) {
    choices.push(mode === "preview" ? { value, label: `${value} · preview only` } : { value, label: `${value} · no provider set up`, disabled: true })
  }
  return choices
}
