import { Input, Label, Select, Text } from "@medusajs/ui"
import { useCronPreview } from "../lib/api"

const PRESETS: { label: string; cron: string }[] = [
  { label: "Every minute", cron: "* * * * *" },
  { label: "Every 5 minutes", cron: "*/5 * * * *" },
  { label: "Every hour", cron: "0 * * * *" },
  { label: "Every day at 09:00", cron: "0 9 * * *" },
  { label: "Weekdays at 09:00", cron: "0 9 * * 1-5" },
  { label: "Every Monday at 09:00", cron: "0 9 * * 1" },
  { label: "First of the month at 00:00", cron: "0 0 1 * *" },
]
const CUSTOM = "custom"

const zones = (): string[] => {
  try {
    return (Intl as any).supportedValuesOf("timeZone") as string[]
  } catch {
    return []
  }
}

export const browserTimezone = () => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC"
  } catch {
    return "UTC"
  }
}

type Props = {
  cron: string
  timezone: string
  onChange: (value: { cron: string; timezone: string }) => void
}

/** Schedule inputs with presets, and the next times it would fire. */
export function CronFields({ cron, timezone, onChange }: Props) {
  const preview = useCronPreview(cron, timezone)
  const preset = PRESETS.find((p) => p.cron === cron.trim())?.cron ?? CUSTOM

  return (
    <div className="flex flex-col gap-y-3">
      <div className="flex flex-col gap-y-1">
        <Label size="small" weight="plus">Schedule</Label>
        <Select value={preset} onValueChange={(v) => v !== CUSTOM && onChange({ cron: v, timezone })}>
          <Select.Trigger><Select.Value placeholder="Pick a schedule" /></Select.Trigger>
          <Select.Content>
            {PRESETS.map((p) => (
              <Select.Item key={p.cron} value={p.cron}>{p.label}</Select.Item>
            ))}
            <Select.Item value={CUSTOM}>Custom</Select.Item>
          </Select.Content>
        </Select>
      </div>
      <div className="flex flex-col gap-y-1">
        <Label size="small" weight="plus">Cron expression</Label>
        <Input
          value={cron}
          onChange={(e) => onChange({ cron: e.target.value, timezone })}
          placeholder="0 9 * * 1-5"
          className="font-mono"
        />
        <Text size="xsmall" className="text-ui-fg-subtle">
          minute · hour · day of month · month · day of week. Checked once a minute.
        </Text>
      </div>
      <div className="flex flex-col gap-y-1">
        <Label size="small" weight="plus">Time zone</Label>
        <Input
          list="automation-timezones"
          value={timezone}
          onChange={(e) => onChange({ cron: cron, timezone: e.target.value })}
          placeholder="UTC"
        />
        <datalist id="automation-timezones">
          {zones().map((z) => <option key={z} value={z} />)}
        </datalist>
      </div>
      {cron.trim() && preview.data && (
        preview.data.valid ? (
          <div className="flex flex-col gap-y-0.5">
            <Text size="xsmall" weight="plus">Next runs</Text>
            {preview.data.next.map((iso) => (
              <Text key={iso} size="xsmall" className="text-ui-fg-subtle">
                {new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short", timeZone: timezone || "UTC" })} {timezone || "UTC"}
              </Text>
            ))}
          </div>
        ) : (
          <Text size="xsmall" className="text-ui-fg-error">{preview.data.error}</Text>
        )
      )}
    </div>
  )
}
