import { useEffect, useState } from "react"

/** "1h 02m 03s", "4m 05s", "12s" */
export function formatRemaining(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000))
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  const seconds = total % 60
  const pad = (n: number) => String(n).padStart(2, "0")
  if (hours >= 24) {
    const days = Math.floor(hours / 24)
    return `${days}d ${hours % 24}h ${pad(minutes)}m`
  }
  if (hours > 0) return `${hours}h ${pad(minutes)}m ${pad(seconds)}s`
  if (minutes > 0) return `${minutes}m ${pad(seconds)}s`
  return `${seconds}s`
}

/** Time left until `until`, ticking every second. Once due, the run is about to resume. */
export function Countdown({ until, prefix = "resumes in " }: { until: string; prefix?: string }) {
  const [now, setNow] = useState(() => Date.now())

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])

  const left = Date.parse(until) - now
  if (!Number.isFinite(left)) return null
  // the maintenance job checks once a minute, so a due wait may still show for a moment
  if (left <= 0) return <span>resuming…</span>
  return (
    <span style={{ fontVariantNumeric: "tabular-nums" }}>
      {prefix}
      {formatRemaining(left)}
    </span>
  )
}
