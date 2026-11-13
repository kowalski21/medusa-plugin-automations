import { NodeResizer, type Node, type NodeProps } from "@xyflow/react"
import { NOTE_COLORS, NOTE_MIN, NOTE_STYLE, type Note } from "../../lib/notes"

export type NoteData = {
  note: Note
  editable: boolean
  onChange: (patch: Partial<Omit<Note, "id">>) => void
}

export type NoteNode = Node<NoteData, "note">

const INK = "#3f3f46"

/** A sticky note: free text on the canvas, for people only. */
export function NoteCard({ data, selected }: NodeProps<NoteNode>) {
  const { note, editable, onChange } = data
  const style = NOTE_STYLE[note.color]
  return (
    <div
      style={{
        width: "100%",
        height: "100%",
        boxSizing: "border-box",
        background: style.paper,
        border: `1.5px solid ${selected && editable ? "var(--bg-interactive, #3b82f6)" : style.edge}`,
        borderRadius: 8,
        boxShadow: "0 1px 3px rgba(0,0,0,0.12)",
        padding: 10,
        display: "flex",
        flexDirection: "column",
        gap: 6,
      }}
    >
      <NodeResizer isVisible={editable && selected} minWidth={NOTE_MIN.w} minHeight={NOTE_MIN.h} />

      {editable && selected && (
        <div className="nodrag" style={{ display: "flex", gap: 5 }}>
          {NOTE_COLORS.map((color) => (
            <button
              key={color}
              type="button"
              aria-label={`${color} note`}
              title={color}
              onClick={() => onChange({ color })}
              style={{
                cursor: "pointer",
                width: 14,
                height: 14,
                borderRadius: 7,
                padding: 0,
                background: NOTE_STYLE[color].dot,
                border: color === note.color ? `2px solid ${INK}` : "1px solid rgba(0,0,0,0.25)",
              }}
            />
          ))}
        </div>
      )}

      {editable ? (
        <textarea
          className="nodrag nowheel"
          value={note.text}
          placeholder="Write a note…"
          spellCheck={false}
          onChange={(event) => onChange({ text: event.target.value })}
          style={{
            flex: 1,
            minHeight: 0,
            resize: "none",
            border: 0,
            outline: "none",
            background: "transparent",
            color: INK,
            font: "inherit",
            fontSize: 13,
            lineHeight: "18px",
          }}
        />
      ) : (
        <div style={{ flex: 1, minHeight: 0, overflow: "auto", whiteSpace: "pre-wrap", wordBreak: "break-word", color: INK, fontSize: 13, lineHeight: "18px" }}>
          {note.text}
        </div>
      )}
    </div>
  )
}
