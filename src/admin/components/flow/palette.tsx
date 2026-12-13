import { Text } from "@medusajs/ui"
import { useEffect, useMemo, useRef, useState } from "react"
import type { NodeTypeInfo, WorkflowInfo } from "../../lib/api"

export type PaletteItem = { type: string; label: string; description: string | null }

type Section = { heading: string; items: (PaletteItem & { tag?: string })[] }

type Props = {
  nodeTypes: NodeTypeInfo[]
  workflows: WorkflowInfo[]
  /** The automation's execution mode, to mark nodes that only work in the other one. */
  mode?: string
  /** Where the palette opens, in pixels from the canvas's top-left corner. */
  at: { left: number; top: number }
  /** Shown above the list, e.g. `Add after "approved"`. */
  context?: string
  onPick: (item: PaletteItem) => void
  onClose: () => void
}

const WIDTH = 320
const HEIGHT = 380

/** The nodes that can be added, as sections: built-in ones first, then workflows by category. */
export function paletteSections(nodeTypes: NodeTypeInfo[], workflows: WorkflowInfo[], query: string, mode?: string): Section[] {
  const q = query.trim().toLowerCase()
  const matches = (item: PaletteItem, extra = "") =>
    !q || `${item.label} ${item.type} ${item.description ?? ""} ${extra}`.toLowerCase().includes(q)

  const core = nodeTypes
    .filter((n) => n.type !== "trigger" && !n.attachment_kind && !n.type.startsWith("workflow:"))
    .map((n) => ({
      type: n.type,
      label: n.label,
      description: n.description,
      tag: n.durable_only && mode !== "durable" ? "durable only" : n.simple_only && mode === "durable" ? "simple only" : undefined,
    }))
    .filter((item) => matches(item))

  const byCategory = new Map<string, Section["items"]>()
  for (const w of workflows) {
    if (w.hidden) continue
    const item = { type: w.node_type, label: w.label, description: w.summary }
    if (!matches(item, w.category ?? "")) continue
    const key = w.category ?? "other"
    byCategory.set(key, [...(byCategory.get(key) ?? []), item])
  }
  // when searching, names that start with the words come first, then names that contain them
  const rank = (item: PaletteItem) => {
    const label = item.label.toLowerCase()
    return !q ? 0 : label.startsWith(q) ? 0 : label.split(/\s+/).some((w) => w.startsWith(q)) ? 1 : label.includes(q) ? 2 : 3
  }
  const ordered = <T extends PaletteItem>(items: T[]) =>
    items.map((item, i) => ({ item, i })).sort((a, b) => rank(a.item) - rank(b.item) || a.i - b.i).map(({ item }) => item)
  const sections: Section[] = core.length ? [{ heading: "Core", items: ordered(core) }] : []
  for (const [heading, items] of [...byCategory].sort(([a], [b]) => a.localeCompare(b))) sections.push({ heading, items: ordered(items) })
  return sections
}

/** A search box over every node that can be added; ↑/↓ choose, Enter adds, Esc closes. */
export function CommandPalette({ nodeTypes, workflows, mode, at, context, onPick, onClose }: Props) {
  const [query, setQuery] = useState("")
  const [active, setActive] = useState(0)
  const box = useRef<HTMLDivElement>(null)
  const sections = useMemo(() => paletteSections(nodeTypes, workflows, query, mode), [nodeTypes, workflows, query, mode])
  const flat = sections.flatMap((s) => s.items)

  useEffect(() => setActive(0), [query])
  useEffect(() => {
    box.current?.querySelector(`[data-index="${active}"]`)?.scrollIntoView({ block: "nearest" })
  }, [active])
  // a click anywhere else closes it
  useEffect(() => {
    const away = (event: PointerEvent) => {
      if (!box.current?.contains(event.target as Node)) onClose()
    }
    document.addEventListener("pointerdown", away, true)
    return () => document.removeEventListener("pointerdown", away, true)
  }, [onClose])

  const onKeyDown = (event: React.KeyboardEvent) => {
    if (event.key === "ArrowDown" || (event.key === "Tab" && !event.shiftKey)) {
      event.preventDefault()
      setActive((i) => (flat.length ? (i + 1) % flat.length : 0))
    } else if (event.key === "ArrowUp" || (event.key === "Tab" && event.shiftKey)) {
      event.preventDefault()
      setActive((i) => (flat.length ? (i - 1 + flat.length) % flat.length : 0))
    } else if (event.key === "Enter") {
      event.preventDefault()
      if (flat[active]) onPick(flat[active])
    } else if (event.key === "Escape") {
      event.preventDefault()
      event.stopPropagation()
      onClose()
    }
  }

  let index = -1
  return (
    <div
      ref={box}
      role="dialog"
      aria-label="Add a node"
      className="nodrag nopan nowheel"
      onKeyDown={onKeyDown}
      style={{
        position: "absolute",
        left: at.left,
        top: at.top,
        width: WIDTH,
        maxHeight: HEIGHT,
        zIndex: 20,
        display: "flex",
        flexDirection: "column",
        background: "var(--bg-base, #fff)",
        border: "1px solid var(--border-base, #e4e4e7)",
        borderRadius: 10,
        boxShadow: "0 12px 32px #0000001f, 0 2px 6px #00000014",
        overflow: "hidden",
      }}
    >
      <input
        autoFocus
        aria-label="Search nodes"
        placeholder="Search nodes…"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        role="combobox"
        aria-expanded
        aria-controls="automation-palette-list"
        aria-activedescendant={flat[active] ? `palette-${active}` : undefined}
        style={{
          border: 0,
          borderBottom: "1px solid var(--border-base, #e4e4e7)",
          padding: "10px 12px",
          fontSize: 13,
          outline: "none",
          background: "transparent",
          color: "inherit",
        }}
      />
      {context && (
        <Text size="xsmall" className="text-ui-fg-muted" style={{ padding: "6px 12px 0" }}>{context}</Text>
      )}
      <div id="automation-palette-list" role="listbox" style={{ overflowY: "auto", padding: "4px 6px 6px", flex: 1 }}>
        {sections.map((section) => (
          <div key={section.heading}>
            <Text size="xsmall" weight="plus" className="text-ui-fg-subtle" style={{ textTransform: "uppercase", letterSpacing: 0.4, padding: "8px 6px 4px" }}>
              {section.heading}
            </Text>
            {section.items.map((item) => {
              const i = ++index
              const on = i === active
              return (
                <div
                  key={item.type}
                  id={`palette-${i}`}
                  data-index={i}
                  role="option"
                  aria-selected={on}
                  onMouseMove={() => !on && setActive(i)}
                  onClick={() => onPick(item)}
                  style={{
                    cursor: "pointer",
                    padding: "6px 8px",
                    borderRadius: 6,
                    background: on ? "var(--bg-base-hover, #f4f4f5)" : "transparent",
                  }}
                >
                  <div style={{ display: "flex", justifyContent: "space-between", gap: 8, fontSize: 12.5, fontWeight: 500 }}>
                    <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{item.label}</span>
                    {item.tag && <span style={{ flex: "none", fontSize: 10.5, color: "var(--fg-muted, #a1a1aa)" }}>{item.tag}</span>}
                  </div>
                  {item.description && (
                    <div style={{ fontSize: 11, color: "var(--fg-subtle, #71717a)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                      {item.description}
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        ))}
        {!flat.length && <Text size="small" className="text-ui-fg-subtle" style={{ padding: 10 }}>Nothing matches.</Text>}
      </div>
      <div style={{ display: "flex", gap: 12, padding: "6px 12px", borderTop: "1px solid var(--border-base, #e4e4e7)", fontSize: 10.5, color: "var(--fg-muted, #a1a1aa)" }}>
        <span>↑↓ move</span><span>↵ add</span><span>esc close</span>
      </div>
    </div>
  )
}

/** Keeps the palette inside the canvas. */
export function placePalette(left: number, top: number, width: number, height: number) {
  return {
    left: Math.max(8, Math.min(left, width - WIDTH - 8)),
    top: Math.max(8, Math.min(top, height - HEIGHT - 8)),
  }
}
