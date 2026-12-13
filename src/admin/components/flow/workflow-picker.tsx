import { Badge, Input, Popover, Text } from "@medusajs/ui"
import { Fragment, useMemo, useState } from "react"
import { useWorkflowCatalog, type WorkflowInfo } from "../../lib/api"

const MONO = "'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, monospace"

/** Whether a workflow matches what was typed: every word must appear somewhere in it. */
export const matchesWorkflow = (
  w: Pick<WorkflowInfo, "id" | "label" | "category" | "summary">,
  query: string,
) => {
  const haystack = `${w.id} ${w.label} ${w.category ?? ""} ${w.summary ?? ""}`.toLowerCase()
  return query
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .every((word) => haystack.includes(word))
}

type Props = {
  value: string | undefined
  onChange: (workflowId: string, defaults?: Record<string, unknown>) => void
}

/** A searchable list of every registered workflow. Typing an id that is not listed is allowed. */
export function WorkflowPicker({ value, onChange }: Props) {
  const catalog = useWorkflowCatalog()
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState("")

  const [category, setCategory] = useState("")
  const [source, setSource] = useState("")
  const read = (name: string): string[] => {
    try {
      const list = JSON.parse(localStorage.getItem("workflow." + name) || "[]")
      return Array.isArray(list) ? list : []
    } catch {
      return []
    }
  }
  const remember = (name: string, list: string[]) => {
    try {
      localStorage.setItem("workflow." + name, JSON.stringify(list))
    } catch {
      /* private browsing */
    }
  }
  const [favorites, setFavorites] = useState(() => read("favorites"))
  const [recent, setRecent] = useState(() => read("recent"))
  const all = catalog.data?.workflows ?? []
  const selected = all.find((w) => w.id === value)
  const shown = useMemo(
    () =>
      all
        .filter((w) => (!w.hidden || w.id === value) && matchesWorkflow(w, query))
        .filter((w) => !source || source === w.source)
        .filter(
          (w) =>
            !category ||
            (category === "@favorites"
              ? favorites.includes(w.id)
              : category === "@recent"
                ? recent.includes(w.id)
                : category === "@presets"
                  ? w.preset
                  : (w.category || "Other") === category),
        )
        .sort((a, b) =>
          category === "@recent"
            ? recent.indexOf(a.id) - recent.indexOf(b.id)
            : (a.category || "Other").localeCompare(b.category || "Other") || a.label.localeCompare(b.label),
        ),
    [all, query, source, category, favorites, recent, value],
  )
  const typed = query.trim()
  // an id the list does not know, offered only while nothing else matches
  const canUseTyped = Boolean(typed) && !/\s/.test(typed) && !shown.length && !source && !category

  const pick = (id: string) => {
    const next = [id, ...recent.filter((v) => v !== id)].slice(0, 10)
    setRecent(next)
    remember("recent", next)
    onChange(id, all.find((w) => w.id === id)?.defaults)
    setOpen(false)
    setQuery("")
  }

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        if (!next) setQuery("")
      }}
    >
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
              <span style={{ fontSize: 11, fontFamily: MONO, color: "var(--fg-subtle, #71717a)" }}>
                {value}
              </span>
            </>
          ) : (
            <span style={{ fontSize: 13, color: "var(--fg-muted, #a1a1aa)" }}>Select a workflow…</span>
          )}
        </button>
      </Popover.Trigger>
      <Popover.Content
        align="start"
        style={{ width: 340, padding: 8, display: "flex", flexDirection: "column", gap: 8 }}
      >
        <Input
          size="small"
          type="search"
          autoFocus
          placeholder="Search by name, id or description"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <div className="flex gap-2 text-xs">
          <select
            aria-label="Workflow group"
            className="min-w-0 flex-1 bg-ui-bg-field"
            value={category}
            onChange={(e) => setCategory(e.target.value)}
          >
            <option value="">All categories</option>
            <option value="@favorites">★ Favorites</option>
            <option value="@recent">Recently used</option>
            <option value="@presets">Presets</option>
            {Array.from(new Set(all.map((w) => w.category || "Other")))
              .sort()
              .map((c) => (
                <option key={c}>{c}</option>
              ))}
          </select>
          <select
            aria-label="Workflow source"
            className="min-w-0 flex-1 bg-ui-bg-field"
            value={source}
            onChange={(e) => setSource(e.target.value)}
          >
            <option value="">All sources</option>
            {Array.from(new Set(all.map((w) => w.source)))
              .sort()
              .map((c) => (
                <option key={c}>{c}</option>
              ))}
          </select>
        </div>
        {catalog.isError && <Text size="xsmall">Could not load workflow catalog.</Text>}
        <div style={{ maxHeight: 320, overflowY: "auto", display: "flex", flexDirection: "column", gap: 2 }}>
          {catalog.isLoading && (
            <Text size="small" className="text-ui-fg-subtle">
              Loading workflows…
            </Text>
          )}
          {canUseTyped && (
            <button type="button" onClick={() => pick(typed)} style={rowStyle(false)}>
              <span style={{ fontSize: 12 }}>
                Use the id <span style={{ fontFamily: MONO }}>{typed}</span>
              </span>
            </button>
          )}
          {shown.map((w, i) => (
            <Fragment key={w.id}>
              {category !== "@recent" && (!i || w.category !== shown[i - 1].category) && (
                <strong className="p-1 text-xs">{w.category || "Other"}</strong>
              )}
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  aria-label={"Favorite " + w.label}
                  aria-pressed={favorites.includes(w.id)}
                  onClick={() => {
                    const next = favorites.includes(w.id)
                      ? favorites.filter((v) => v !== w.id)
                      : [...favorites, w.id]
                    setFavorites(next)
                    remember("favorites", next)
                  }}
                >
                  {favorites.includes(w.id) ? "★" : "☆"}
                </button>
                <button
                  className="min-w-0 flex-1"
                  type="button"
                  onClick={() => pick(w.id)}
                  style={rowStyle(w.id === value)}
                >
                  <span style={{ display: "flex", alignItems: "center", gap: 6 }}>
                    <span style={{ fontSize: 13, fontWeight: 500, flex: 1 }}>{w.label}</span>
                    {w.category && <Badge size="2xsmall">{w.category}</Badge>}
                    {w.hidden && (
                      <Badge size="2xsmall" color="grey">
                        hidden
                      </Badge>
                    )}
                  </span>
                  <span style={{ fontSize: 11, fontFamily: MONO, color: "var(--fg-subtle, #71717a)" }}>
                    {w.id}
                  </span>
                  {w.summary && (
                    <span
                      style={{
                        fontSize: 11,
                        color: "var(--fg-muted, #a1a1aa)",
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        whiteSpace: "nowrap",
                      }}
                    >
                      {w.summary}
                    </span>
                  )}
                  <small>
                    {w.source} · {w.typed ? "Typed" : "JSON"}
                    {w.require_approval ? " · Approval required" : ""}
                  </small>
                </button>
              </div>
            </Fragment>
          ))}
          {!catalog.isLoading && !shown.length && !canUseTyped && (
            <Text size="small" className="text-ui-fg-subtle">
              No workflow matches.
            </Text>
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
