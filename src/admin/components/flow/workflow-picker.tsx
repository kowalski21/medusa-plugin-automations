import { Badge, Input, Popover, Text } from "@medusajs/ui"
import { useMemo, useState } from "react"
import { useWorkflowCatalog, type WorkflowInfo } from "../../lib/api"

const MONO = "'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, monospace"

/** Whether a workflow matches what was typed: every word must appear somewhere in it. */
export const matchesWorkflow = (w: Pick<WorkflowInfo, "id" | "label" | "category" | "summary">, query: string) => {
  const haystack = `${w.id} ${w.label} ${w.category ?? ""} ${w.summary ?? ""}`.toLowerCase()
  return query
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .every((word) => haystack.includes(word))
}

type Props = {
  value: string | undefined
  onChange: (workflowId: string) => void
}

/** A searchable list of every registered workflow. Typing an id that is not listed is allowed. */
export function WorkflowPicker({ value, onChange }: Props) {
  const catalog = useWorkflowCatalog()
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState("")

  const all = catalog.data?.workflows ?? []
  const selected = all.find((w) => w.id === value)
  const shown = useMemo(
    () =>
      all
        .filter((w) => matchesWorkflow(w, query))
        .sort((a, b) => Number(a.hidden) - Number(b.hidden) || a.id.localeCompare(b.id))
        .slice(0, 100),
    [all, query]
  )
  const typed = query.trim()
  // an id the list does not know, offered only while nothing else matches
  const canUseTyped = Boolean(typed) && !/\s/.test(typed) && !shown.length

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
              <span style={{ fontSize: 13, fontWeight: 500 }}>{selected?.label ?? value}</span>
              <span style={{ fontSize: 11, fontFamily: MONO, color: "var(--fg-subtle, #71717a)" }}>{value}</span>
            </>
          ) : (
            <span style={{ fontSize: 13, color: "var(--fg-muted, #a1a1aa)" }}>Select a workflow…</span>
          )}
        </button>
      </Popover.Trigger>
      <Popover.Content align="start" style={{ width: 340, padding: 8, display: "flex", flexDirection: "column", gap: 8 }}>
        <Input
          size="small"
          type="search"
          autoFocus
          placeholder="Search by name, id or description"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <div style={{ maxHeight: 320, overflowY: "auto", display: "flex", flexDirection: "column", gap: 2 }}>
          {catalog.isLoading && <Text size="small" className="text-ui-fg-subtle">Loading workflows…</Text>}
          {canUseTyped && (
            <button type="button" onClick={() => pick(typed)} style={rowStyle(false)}>
              <span style={{ fontSize: 12 }}>Use the id <span style={{ fontFamily: MONO }}>{typed}</span></span>
            </button>
          )}
          {shown.map((w) => (
            <button key={w.id} type="button" onClick={() => pick(w.id)} style={rowStyle(w.id === value)}>
              <span style={{ display: "flex", alignItems: "center", gap: 6 }}>
                <span style={{ fontSize: 13, fontWeight: 500, flex: 1 }}>{w.label}</span>
                {w.category && <Badge size="2xsmall">{w.category}</Badge>}
                {w.hidden && <Badge size="2xsmall" color="grey">hidden</Badge>}
              </span>
              <span style={{ fontSize: 11, fontFamily: MONO, color: "var(--fg-subtle, #71717a)" }}>{w.id}</span>
              {w.summary && (
                <span style={{ fontSize: 11, color: "var(--fg-muted, #a1a1aa)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                  {w.summary}
                </span>
              )}
            </button>
          ))}
          {!catalog.isLoading && !shown.length && !canUseTyped && (
            <Text size="small" className="text-ui-fg-subtle">No workflow matches.</Text>
          )}
        </div>
      </Popover.Content>
    </Popover>
  )
}

const rowStyle = (active: boolean): React.CSSProperties => ({
  textAlign: "left",
  cursor: "pointer",
  padding: "6px 8px",
  borderRadius: 6,
  border: "none",
  background: active ? "var(--bg-subtle-pressed, #e4e4e7)" : "transparent",
  color: "var(--fg-base, #18181b)",
  display: "flex",
  flexDirection: "column",
  gap: 1,
})
