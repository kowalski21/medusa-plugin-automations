import { useEffect, useRef } from "react"
import { sql } from "@codemirror/lang-sql"
import { foldGutter, syntaxHighlighting, defaultHighlightStyle } from "@codemirror/language"
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands"
import { EditorState } from "@codemirror/state"
import { drawSelection, EditorView, highlightActiveLine, highlightActiveLineGutter, keymap, lineNumbers } from "@codemirror/view"

const editorTheme = EditorView.theme({
  "&": {
    height: "100%",
    display: "flex",
    flexDirection: "column",
    fontSize: "12px",
    color: "var(--fg-base, #18181b)",
    backgroundColor: "var(--bg-field, #fff)",
  },
  ".cm-content": {
    fontFamily: "'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, monospace",
    minHeight: "210px",
    padding: "8px 0",
  },
  ".cm-gutters": {
    color: "var(--fg-muted, #a1a1aa)",
    backgroundColor: "var(--bg-subtle, #fafafa)",
    borderRight: "1px solid var(--border-base, #e4e4e7)",
  },
  ".cm-activeLine": { backgroundColor: "rgba(127, 127, 127, 0.08)" },
  ".cm-activeLineGutter": { backgroundColor: "rgba(127, 127, 127, 0.08)" },
  ".cm-scroller": { overflow: "auto" },
})

export function SqlEditor({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  const host = useRef<HTMLDivElement>(null)
  const view = useRef<EditorView | null>(null)
  const onChangeRef = useRef(onChange)
  onChangeRef.current = onChange

  useEffect(() => {
    if (!host.current) return
    const state = EditorState.create({
      doc: value,
      extensions: [
        lineNumbers(),
        foldGutter(),
        history(),
        drawSelection(),
        highlightActiveLine(),
        highlightActiveLineGutter(),
        sql(),
        syntaxHighlighting(defaultHighlightStyle),
        keymap.of([...defaultKeymap, ...historyKeymap, indentWithTab]),
        editorTheme,
        EditorView.updateListener.of((update) => {
          if (update.docChanged) onChangeRef.current(update.state.doc.toString())
        }),
      ],
    })
    const editor = new EditorView({ state, parent: host.current })
    editor.dom.setAttribute("aria-label", "PostgreSQL query")
    view.current = editor
    return () => {
      editor.destroy()
      view.current = null
    }
  }, [])

  useEffect(() => {
    const editor = view.current
    if (!editor) return
    const current = editor.state.doc.toString()
    if (current !== value) {
      editor.dispatch({ changes: { from: 0, to: current.length, insert: value } })
    }
  }, [value])

  return (
    <div style={{ overflow: "hidden", border: "1px solid var(--border-base, #e4e4e7)", borderRadius: 6 }}>
      <div ref={host} style={{ height: 260 }} />
    </div>
  )
}
