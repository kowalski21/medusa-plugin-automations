import { Badge, Input, Popover, Text } from "@medusajs/ui"
import { useQuery } from "@tanstack/react-query"
import { useState } from "react"
import { sdk } from "../../lib/sdk"

const MONO = "'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, monospace"

type Row = { id: string; name: string; description: string | null; trigger_type: string; is_active: boolean }

type Props = {
  value: string | undefined
  /** The automation being edited; it cannot run itself. */
  excludeId?: string
  reusable?: boolean
  onChange: (automationId: string) => void
}

/** A searchable list of the other automations. */
export function AutomationPicker({ value, excludeId, onChange, reusable }: Props) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState("")

  const list = useQuery({
    queryKey: ["automation-picker", query.trim(), reusable, excludeId],
    enabled: open || Boolean(value),
    staleTime: 10_000,
    queryFn: () =>
      sdk.client.fetch<{ automations: Row[] }>("/admin/automations", {
        query: { limit: 100, ...(reusable ? {reusable:"true",parent:excludeId}:{}), ...(query.trim() ? { q: query.trim() } : {}) },
      }),
  })
  const selectedRow = useQuery({
    queryKey: ["automation", value],
    enabled: Boolean(value),
    staleTime: 30_000,
    queryFn: () => sdk.client.fetch<{ automation: Row }>(`/admin/automations/${value}`),
    retry: false,
  })

  const rows = (list.data?.automations ?? []).filter((a) => a.id !== excludeId)
  const selected = selectedRow.data?.automation

  const pick = (id: string) => {
    onChange(id)
    setOpen(false)
    setQuery("")
  }

  return (
    <Popover open={open} onOpenChange={(next) => { setOpen(next); if (!next) setQuery("") }}>
      <Popover.Trigger asChild>
        <button
          type="button"
          style={{
            width: "100%",
            textAlign: "left",
            cursor: "pointer",
            padding: "6px 10px",
            borderRadius: 6,
            border: "1px solid var(--border-base, #e4e4e7)",
            background: "var(--bg-field, #fff)",
            color: "var(--fg-base, #18181b)",
            display: "flex",
            flexDirection: "column",
            gap: 2,
          }}
        >
          {value ? (
            <>
              <span style={{ fontSize: 13, fontWeight: 500 }}>
                {selected?.name ?? (selectedRow.isError ? "Not found" : "Loading…")}
              </span>
              <span style={{ fontSize: 11, fontFamily: MONO, color: "var(--fg-subtle, #71717a)" }}>{value}</span>
            </>
          ) : (
            <span style={{ fontSize: 13, color: "var(--fg-muted, #a1a1aa)" }}>Select an automation…</span>
          )}
        </button>
      </Popover.Trigger>
      <Popover.Content align="start" style={{ width: 340, padding: 8, display: "flex", flexDirection: "column", gap: 8 }}>
        <Input
          size="small"
          type="search"
          autoFocus
          placeholder="Search by name or description"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <div style={{ maxHeight: 320, overflowY: "auto", display: "flex", flexDirection: "column", gap: 2 }}>
          {list.isLoading && <Text size="small" className="text-ui-fg-subtle">Loading automations…</Text>}
          {rows.map((a) => (
            <button
              key={a.id}
              type="button"
              onClick={() => pick(a.id)}
              style={{
                textAlign: "left",
                cursor: "pointer",
                padding: "6px 8px",
                borderRadius: 6,
                border: "none",
                background: a.id === value ? "var(--bg-subtle-pressed, #e4e4e7)" : "transparent",
                color: "var(--fg-base, #18181b)",
                display: "flex",
                flexDirection: "column",
                gap: 1,
              }}
            >
              <span style={{ display: "flex", alignItems: "center", gap: 6 }}>
                <span style={{ fontSize: 13, fontWeight: 500, flex: 1 }}>{a.name}</span>
                <Badge size="2xsmall">{a.trigger_type}</Badge>
                {!a.is_active && <Badge size="2xsmall" color="grey">inactive</Badge>}
              </span>
              {a.description && (
                <span style={{ fontSize: 11, color: "var(--fg-muted, #a1a1aa)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                  {a.description}
                </span>
              )}
            </button>
          ))}
          {!list.isLoading && !rows.length && <Text size="small" className="text-ui-fg-subtle">No other automation matches.</Text>}
        </div>
      </Popover.Content>
    </Popover>
  )
}
