import { Input, Text } from "@medusajs/ui"
import { useMemo, useState } from "react"
import type { NodeTypeInfo, WorkflowInfo } from "../../lib/api"
import { PALETTE_MIME } from "./canvas"

export type PaletteItem = { type: string; label: string; description: string | null }

type Props = {
  nodeTypes: NodeTypeInfo[]
  workflows: WorkflowInfo[]
  onAdd: (item: PaletteItem) => void
}

function Item({ item, onAdd }: { item: PaletteItem; onAdd: (item: PaletteItem) => void }) {
  return (
    <div
      draggable
      role="button"
      tabIndex={0}
      title={item.description ?? item.type}
      onDragStart={(event) => {
        event.dataTransfer.setData(PALETTE_MIME, JSON.stringify({ type: item.type, label: item.label }))
        event.dataTransfer.effectAllowed = "move"
      }}
      onClick={() => onAdd(item)}
      onKeyDown={(event) => event.key === "Enter" && onAdd(item)}
      style={{
        cursor: "grab",
        flex: "none",
        padding: "6px 8px",
        borderRadius: 6,
        border: "1px solid var(--border-base, #e4e4e7)",
        background: "var(--bg-base, #fff)",
        fontSize: 12,
        lineHeight: "16px",
        overflow: "hidden",
        textOverflow: "ellipsis",
        whiteSpace: "nowrap",
      }}
    >
      {item.label}
    </div>
  )
}

/** The nodes that can be added: built-in ones first, then workflows by category. */
export function Palette({ nodeTypes, workflows, onAdd }: Props) {
  const [query, setQuery] = useState("")
  const q = query.trim().toLowerCase()
  const matches = (item: PaletteItem, extra = "") =>
    !q || `${item.label} ${item.type} ${extra}`.toLowerCase().includes(q)

  const core = useMemo(
    () =>
      nodeTypes
        .filter((n) => n.type !== "trigger" && !n.attachment_kind)
        .map((n) => ({ type: n.type, label: n.label, description: n.description }))
        .filter((item) => matches(item)),
    [nodeTypes, q]
  )

  const groups = useMemo(() => {
    const byCategory = new Map<string, PaletteItem[]>()
    for (const w of workflows) {
      if (w.hidden) {
        continue
      }
      const item = { type: w.node_type, label: w.label, description: w.summary }
      if (!matches(item, w.category ?? "")) {
        continue
      }
      const key = w.category ?? "other"
      byCategory.set(key, [...(byCategory.get(key) ?? []), item])
    }
    return [...byCategory].sort(([a], [b]) => a.localeCompare(b))
  }, [workflows, q])

  const Heading = ({ children }: { children: string }) => (
    <Text size="xsmall" weight="plus" className="text-ui-fg-subtle" style={{ textTransform: "uppercase", letterSpacing: 0.4, marginTop: 8 }}>
      {children}
    </Text>
  )

  return (
    <div style={{ width: 220, flex: "none", display: "flex", flexDirection: "column", gap: 6, padding: 12, overflowY: "auto", borderRight: "1px solid var(--border-base, #e4e4e7)" }}>
      <Input size="small" placeholder="Search nodes" value={query} onChange={(e) => setQuery(e.target.value)} />
      <Text size="xsmall" className="text-ui-fg-muted">Drag onto the canvas, or click to add.</Text>

      {core.length > 0 && <Heading>Core</Heading>}
      {core.map((item) => <Item key={item.type} item={item} onAdd={onAdd} />)}

      {groups.map(([category, items]) => (
        <div key={category} style={{ display: "flex", flexDirection: "column", gap: 6, flex: "none" }}>
          <Heading>{category}</Heading>
          {items.map((item) => <Item key={item.type} item={item} onAdd={onAdd} />)}
        </div>
      ))}

      {!core.length && !groups.length && <Text size="small" className="text-ui-fg-subtle">Nothing matches.</Text>}
    </div>
  )
}
