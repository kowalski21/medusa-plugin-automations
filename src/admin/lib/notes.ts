import type { Automation } from "./api"

/** A sticky note on the canvas. Notes are only for people: runs never see them. */
export type Note = {
  id: string
  x: number
  y: number
  w: number
  h: number
  text: string
  color: NoteColor
}

export const NOTE_COLORS = ["yellow", "blue", "green", "pink", "grey"] as const
export type NoteColor = (typeof NOTE_COLORS)[number]

/** Ids of notes start with this; the id of a node never can, so the two cannot clash. */
export const NOTE_PREFIX = "sticky:"
export const isNoteId = (id: string) => id.startsWith(NOTE_PREFIX)

export const NOTE_MIN = { w: 140, h: 80 }

export const newNoteId = () => `${NOTE_PREFIX}${Math.random().toString(36).slice(2, 10)}`

export const newNote = (position: { x: number; y: number }, color: NoteColor = "yellow"): Note => ({
  id: newNoteId(),
  x: position.x,
  y: position.y,
  w: 220,
  h: 140,
  text: "",
  color,
})

const num = (value: unknown, fallback: number) => (typeof value === "number" && Number.isFinite(value) ? value : fallback)

/** Keeps what is usable from stored notes; anything malformed is dropped. */
export function cleanNotes(raw: unknown): Note[] {
  if (!Array.isArray(raw)) return []
  const seen = new Set<string>()
  const notes: Note[] = []
  for (const item of raw) {
    if (!item || typeof item !== "object") continue
    const n = item as Record<string, unknown>
    const id = typeof n.id === "string" && isNoteId(n.id) && !seen.has(n.id) ? n.id : newNoteId()
    seen.add(id)
    notes.push({
      id,
      x: num(n.x, 0),
      y: num(n.y, 0),
      w: Math.max(NOTE_MIN.w, num(n.w, 220)),
      h: Math.max(NOTE_MIN.h, num(n.h, 140)),
      text: typeof n.text === "string" ? n.text.slice(0, 5000) : "",
      color: (NOTE_COLORS as readonly unknown[]).includes(n.color) ? (n.color as NoteColor) : "yellow",
    })
  }
  return notes.slice(0, 100)
}

export const savedNotes = (automation: Pick<Automation, "metadata">): Note[] => cleanNotes(automation.metadata?.notes)

/** Colours of a note: its paper and its ink, for light and dark themes alike. */
export const NOTE_STYLE: Record<NoteColor, { paper: string; edge: string; dot: string }> = {
  yellow: { paper: "#fef3c7", edge: "#f5d565", dot: "#f5c542" },
  blue: { paper: "#dbeafe", edge: "#93c5fd", dot: "#60a5fa" },
  green: { paper: "#d1fae5", edge: "#6ee7b7", dot: "#34d399" },
  pink: { paper: "#fce7f3", edge: "#f9a8d4", dot: "#f472b6" },
  grey: { paper: "#e4e4e7", edge: "#a1a1aa", dot: "#a1a1aa" },
}
