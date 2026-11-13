import { useState } from "react"

const COLOR = {
  key: "var(--fg-base, #18181b)",
  string: "var(--tag-green-text, #15803d)",
  number: "var(--tag-blue-text, #1d4ed8)",
  boolean: "var(--tag-purple-text, #7e22ce)",
  null: "var(--fg-muted, #a1a1aa)",
  punct: "var(--fg-muted, #a1a1aa)",
}

const isContainer = (value: unknown): value is Record<string, unknown> | unknown[] =>
  typeof value === "object" && value !== null

const MAX_STRING = 2000

function Scalar({ value }: { value: unknown }) {
  if (typeof value === "string") {
    const shown = value.length > MAX_STRING ? `${value.slice(0, MAX_STRING)}… (${value.length} characters)` : value
    return <span style={{ color: COLOR.string, whiteSpace: "pre-wrap", wordBreak: "break-word" }}>{JSON.stringify(shown)}</span>
  }
  if (typeof value === "number") return <span style={{ color: COLOR.number }}>{String(value)}</span>
  if (typeof value === "boolean") return <span style={{ color: COLOR.boolean }}>{String(value)}</span>
  if (value === null) return <span style={{ color: COLOR.null }}>null</span>
  return <span style={{ color: COLOR.null }}>{String(value)}</span>
}

const summary = (value: Record<string, unknown> | unknown[]) => {
  const size = Array.isArray(value) ? value.length : Object.keys(value).length
  return Array.isArray(value) ? `${size} item${size === 1 ? "" : "s"}` : `${size} key${size === 1 ? "" : "s"}`
}

function Entry({ name, value, depth, last }: { name?: string; value: unknown; depth: number; last: boolean }) {
  const [open, setOpen] = useState(depth < 2)
  const comma = last ? "" : ","
  const label =
    name === undefined ? null : (
      <>
        <span style={{ color: COLOR.key }}>{JSON.stringify(name)}</span>
        <span style={{ color: COLOR.punct }}>: </span>
      </>
    )

  if (!isContainer(value)) {
    return (
      <div>
        {label}
        <Scalar value={value} />
        <span style={{ color: COLOR.punct }}>{comma}</span>
      </div>
    )
  }

  const array = Array.isArray(value)
  const entries = array ? value.map((v, i) => [String(i), v] as const) : Object.entries(value)
  const [openBracket, closeBracket] = array ? ["[", "]"] : ["{", "}"]

  if (entries.length === 0) {
    return (
      <div>
        {label}
        <span style={{ color: COLOR.punct }}>{openBracket + closeBracket + comma}</span>
      </div>
    )
  }

  return (
    <div>
      <div
        onClick={() => setOpen((v) => !v)}
        style={{ cursor: "pointer", userSelect: "none", marginLeft: -12, paddingLeft: 12, position: "relative" }}
        title={open ? "Collapse" : "Expand"}
      >
        <span style={{ position: "absolute", left: 0, color: COLOR.punct, fontSize: 9 }}>{open ? "▼" : "▶"}</span>
        {label}
        <span style={{ color: COLOR.punct }}>{openBracket}</span>
        {!open && (
          <span style={{ color: COLOR.punct }}>
            {" "}
            {summary(value)} {closeBracket}
            {comma}
          </span>
        )}
      </div>
      {open && (
        <>
          <div style={{ marginLeft: 14, borderLeft: "1px solid var(--border-base, #e4e4e7)", paddingLeft: 8 }}>
            {entries.map(([key, child], index) => (
              <Entry key={key} name={array ? undefined : key} value={child} depth={depth + 1} last={index === entries.length - 1} />
            ))}
          </div>
          <div style={{ color: COLOR.punct }}>
            {closeBracket}
            {comma}
          </div>
        </>
      )}
    </div>
  )
}

/** A JSON value as a collapsible, colour-coded tree, with copy and expand/collapse all. */
export function JsonView({ value, maxHeight = 260 }: { value: unknown; maxHeight?: number }) {
  // changing the key remounts the tree, which resets every node's open state
  const [version, setVersion] = useState(0)
  // the depth the root starts at: nodes deeper than 2 start closed
  const [start, setStart] = useState(0)
  const [copied, setCopied] = useState(false)

  if (value === undefined) {
    return <div style={box}>—</div>
  }

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(JSON.stringify(value, null, 2))
      setCopied(true)
      setTimeout(() => setCopied(false), 1200)
    } catch {
      // clipboard blocked: nothing to do
    }
  }

  const nested = isContainer(value)
  const action = (label: string, onClick: () => void) => (
    <button
      type="button"
      onClick={onClick}
      style={{ border: 0, background: "transparent", cursor: "pointer", color: "var(--fg-subtle, #71717a)", fontSize: 11, padding: "0 4px" }}
    >
      {label}
    </button>
  )

  return (
    <div style={{ ...box, padding: 0 }}>
      <div style={{ display: "flex", justifyContent: "flex-end", gap: 2, padding: "2px 4px", borderBottom: "1px solid var(--border-base, #e4e4e7)" }}>
        {nested && action("Expand all", () => { setStart(-99); setVersion((v) => v + 1) })}
        {nested && action("Collapse all", () => { setStart(1); setVersion((v) => v + 1) })}
        {action(copied ? "Copied" : "Copy", copy)}
      </div>
      <div style={{ padding: "6px 8px 6px 20px", maxHeight, overflow: "auto" }}>
        <Entry key={`${version}`} value={value} depth={start} last />
      </div>
    </div>
  )
}

const box: React.CSSProperties = {
  borderRadius: 6,
  fontSize: 11,
  lineHeight: "17px",
  fontFamily: "'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, monospace",
  background: "var(--bg-subtle, #fafafa)",
  border: "1px solid var(--border-base, #e4e4e7)",
  padding: 8,
}
