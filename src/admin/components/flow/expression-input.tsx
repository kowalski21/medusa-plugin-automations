import { Input, Text } from "@medusajs/ui"
import { createContext, useContext, useMemo, useRef, useState } from "react"
import { completionsAt, type Completion, type Scope } from "../../lib/expression-scope"
import { previewExpression } from "../../lib/preview"

/** What expressions in the open node can refer to. Provided by the node editor. */
export const ExpressionScopeContext = createContext<Scope | null>(null)

const EMPTY_SCOPE: Scope = {
  json: { value: undefined, source: "none" },
  trigger: { value: undefined, source: "none" },
  vars: {},
  nodes: new Map(),
}

const KIND_MARK: Record<string, string> = { field: "·", method: "ƒ", variable: "$", function: "ƒ", node: "▣" }

type Props = {
  /** The expression without its leading `=`. */
  value: string
  onChange: (value: string) => void
}

/**
 * A text box for an expression. Typing inside `{{ }}` suggests what can be
 * written there (fields of the previous node's output, other nodes, methods)
 * and shows what the expression gives for the selected run.
 */
export function ExpressionInput({ value, onChange }: Props) {
  const scope = useContext(ExpressionScopeContext) ?? EMPTY_SCOPE
  const input = useRef<HTMLInputElement>(null)
  const [cursor, setCursor] = useState(value.length)
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(0)

  // `=` is part of the stored value; positions here are within `value`
  const completion: Completion | null = useMemo(
    () => (open ? completionsAt(`=${value}`, cursor + 1, scope) : null),
    [open, value, cursor, scope]
  )
  const preview = useMemo(() => previewExpression(`=${value}`, scope), [value, scope])

  const accept = (index: number) => {
    if (!completion) return
    const item = completion.items[index]
    const insert = item.insert ?? item.label
    // completion positions count the leading `=`
    const from = completion.from - 1
    const to = completion.to - 1
    const next = value.slice(0, from) + insert + value.slice(to)
    const caret = from + insert.length
    onChange(next)
    setCursor(caret)
    setActive(0)
    setOpen(true)
    requestAnimationFrame(() => input.current?.setSelectionRange(caret, caret))
  }

  const items = completion?.items ?? []

  return (
    <div style={{ position: "relative", flex: 1, minWidth: 0 }}>
      <Input
        ref={input}
        size="small"
        style={{ fontFamily: "'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, monospace", fontSize: 12 }}
        value={value}
        placeholder="{{ $json.field }}"
        onChange={(e) => {
          onChange(e.target.value)
          setCursor(e.target.selectionStart ?? e.target.value.length)
          setActive(0)
          setOpen(true)
        }}
        onSelect={(e) => setCursor((e.target as HTMLInputElement).selectionStart ?? value.length)}
        onBlur={() => setOpen(false)}
        onKeyDown={(e) => {
          if (e.key === " " && e.ctrlKey) {
            e.preventDefault()
            setOpen(true)
            return
          }
          if (!items.length) return
          if (e.key === "ArrowDown") {
            e.preventDefault()
            setActive((i) => (i + 1) % items.length)
          } else if (e.key === "ArrowUp") {
            e.preventDefault()
            setActive((i) => (i - 1 + items.length) % items.length)
          } else if (e.key === "Enter" || e.key === "Tab") {
            e.preventDefault()
            accept(active)
          } else if (e.key === "Escape") {
            e.preventDefault()
            setOpen(false)
          }
        }}
      />

      {items.length > 0 && (
        <div
          role="listbox"
          style={{
            position: "absolute",
            zIndex: 50,
            left: 0,
            right: 0,
            top: "100%",
            marginTop: 2,
            maxHeight: 200,
            overflowY: "auto",
            borderRadius: 6,
            border: "1px solid var(--border-base, #e4e4e7)",
            background: "var(--bg-base, #fff)",
            boxShadow: "var(--elevation-flyout, 0 4px 12px rgba(0,0,0,0.12))",
          }}
        >
          {items.map((item, index) => (
            <div
              key={`${item.kind}:${item.label}`}
              role="option"
              aria-selected={index === active}
              // keep focus in the input: a click must not blur it first
              onMouseDown={(e) => {
                e.preventDefault()
                accept(index)
              }}
              onMouseEnter={() => setActive(index)}
              style={{
                display: "flex",
                gap: 8,
                alignItems: "baseline",
                padding: "4px 8px",
                cursor: "pointer",
                fontSize: 12,
                background: index === active ? "var(--bg-base-hover, #f4f4f5)" : undefined,
              }}
            >
              <span style={{ width: 12, color: "var(--fg-muted, #a1a1aa)", textAlign: "center" }}>{KIND_MARK[item.kind]}</span>
              <span style={{ fontFamily: "'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, monospace" }}>{item.label}</span>
              {item.detail && <span style={{ marginLeft: "auto", color: "var(--fg-muted, #a1a1aa)", fontSize: 11 }}>{item.detail}</span>}
            </div>
          ))}
        </div>
      )}

      {preview && !(preview.kind === "error" && items.length > 0) && (
        <Text
          size="xsmall"
          className={preview.kind === "error" ? "text-ui-fg-error" : "text-ui-fg-subtle"}
          style={{ marginTop: 4, fontFamily: preview.kind === "value" ? "'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, monospace" : undefined, wordBreak: "break-word" }}
        >
          {preview.kind === "error" ? preview.message : `→ ${preview.text}`}
        </Text>
      )}
    </div>
  )
}
