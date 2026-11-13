import { Text } from "@medusajs/ui"

const DOT: Record<string, { color: string; label: string }> = {
  success: { color: "var(--tag-green-icon, #10b981)", label: "success" },
  failed: { color: "var(--tag-red-icon, #ef4444)", label: "failed" },
  running: { color: "var(--tag-orange-icon, #f59e0b)", label: "running" },
  waiting: { color: "var(--tag-orange-icon, #f59e0b)", label: "waiting" },
  canceled: { color: "var(--fg-muted, #a1a1aa)", label: "canceled" },
}

const rtf = new Intl.RelativeTimeFormat(undefined, { numeric: "auto", style: "short" })

/** "3 min ago", "yesterday"; a date for anything older than a month. */
export function relativeTime(iso: string | null | undefined, now = Date.now()): string {
  if (!iso) return ""
  const diff = new Date(iso).getTime() - now
  const abs = Math.abs(diff)
  const units: [Intl.RelativeTimeFormatUnit, number][] = [["second", 1000], ["minute", 60_000], ["hour", 3_600_000], ["day", 86_400_000]]
  if (abs < 45_000) return "just now"
  if (abs > 30 * 86_400_000) return new Date(iso).toLocaleDateString()
  let chosen = units[0]
  for (const unit of units) if (abs >= unit[1]) chosen = unit
  return rtf.format(Math.round(diff / chosen[1]), chosen[0])
}

/** A coloured dot and the status, such as "● failed". Running pulses. */
export function StatusDot({ status, text }: { status: string; text?: string }) {
  const style = DOT[status] ?? DOT.canceled
  return (
    <span style={{ display: "inline-flex", alignItems: "center", gap: 6, whiteSpace: "nowrap" }}>
      <span
        className={status === "running" ? "automation-live-dot" : undefined}
        style={{ width: 8, height: 8, borderRadius: 999, background: style.color, flex: "none" }}
      />
      <Text size="small">{text ?? style.label}</Text>
    </span>
  )
}
