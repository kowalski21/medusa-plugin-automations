/** The notification channels a Medusa application can send on, with the providers behind each. */

export type ProviderRecord = { id: string; name?: string | null; handle?: string | null; is_enabled?: boolean | null; channels?: string[] | null }

export type NotificationChannel = {
  channel: string
  providers: { id: string; name: string; is_enabled: boolean }[]
}

/** One entry per channel, the providers that serve it listed inside, sorted by channel. A provider with several channels is in each. */
export function channelsOf(providers: ProviderRecord[]): NotificationChannel[] {
  const byChannel = new Map<string, NotificationChannel>()
  for (const provider of providers) {
    for (const raw of provider.channels ?? []) {
      const channel = String(raw).trim()
      if (!channel) continue
      const entry = byChannel.get(channel) ?? { channel, providers: [] }
      entry.providers.push({ id: provider.id, name: provider.name || provider.handle || provider.id, is_enabled: provider.is_enabled !== false })
      byChannel.set(channel, entry)
    }
  }
  return [...byChannel.values()].sort((a, b) => a.channel.localeCompare(b.channel))
}
