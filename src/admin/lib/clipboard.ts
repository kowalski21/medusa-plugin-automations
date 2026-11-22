import type { AutomationAttachment, AutomationConnection, AutomationGraph, AutomationNode } from "../../types"
import { TRIGGER_TYPE, uniqueId, uniqueName } from "./graph-edit"
import { cleanNotes, isNoteId, newNoteId, type Note } from "./notes"

type Point = { x: number; y: number }
export type Positions = Record<string, Point>

export const CLIPBOARD_KIND = "medusa-automation-nodes"

/** What copying puts on the clipboard: the chosen nodes, the wires between them, and the notes. */
export type ClipboardPayload = {
  kind: typeof CLIPBOARD_KIND
  version: 1
  nodes: AutomationNode[]
  connections: AutomationConnection[]
  attachments?: AutomationAttachment[]
  positions: Positions
  notes: Note[]
}

/** The trigger cannot be copied: there is one per automation. Returns null when nothing can be. */
export function copySelection(
  graph: AutomationGraph,
  positions: Positions,
  notes: Note[],
  ids: string[]
): ClipboardPayload | null {
  const chosen = new Set(ids)
  let size = 0
  while (size !== chosen.size) {
    size = chosen.size
    for (const { source, target } of graph.attachments ?? []) if (chosen.has(target)) chosen.add(source)
  }
  const nodes = graph.nodes.filter((n) => chosen.has(n.id) && n.type !== TRIGGER_TYPE)
  const kept = new Set(nodes.map((n) => n.id))
  const picked = notes.filter((n) => chosen.has(n.id))
  if (!nodes.length && !picked.length) return null

  return {
    kind: CLIPBOARD_KIND,
    version: 1,
    nodes: structuredClone(nodes),
    connections: graph.connections.filter((c) => kept.has(c.source) && kept.has(c.target)).map((c) => ({ ...c })),
    ...(graph.attachments ? { attachments: graph.attachments.filter((c) => kept.has(c.source) && kept.has(c.target)) } : {}),
    positions: Object.fromEntries(nodes.flatMap((n) => (positions[n.id] ? [[n.id, positions[n.id]]] : []))),
    notes: structuredClone(picked),
  }
}

/** Reads clipboard text; null when it is not something this editor copied. */
export function parseClipboard(text: string): ClipboardPayload | null {
  let raw: any
  try {
    raw = JSON.parse(text)
  } catch {
    return null
  }
  if (!raw || raw.kind !== CLIPBOARD_KIND || !Array.isArray(raw.nodes) || !Array.isArray(raw.connections)) return null
  const nodes: AutomationNode[] = raw.nodes.filter(
    (n: any) => n && typeof n.id === "string" && typeof n.name === "string" && typeof n.type === "string" && n.type !== TRIGGER_TYPE
  )
  const ids = new Set(nodes.map((n) => n.id))
  return {
    kind: CLIPBOARD_KIND,
    version: 1,
    nodes,
    connections: raw.connections.filter(
      (c: any) => c && ids.has(c.source) && ids.has(c.target)
    ),
    ...(Array.isArray(raw.attachments) ? { attachments: raw.attachments.filter(
      (c: any) => c && ids.has(c.source) && ids.has(c.target) && typeof c.port === "string"
    ) } : {}),
    positions: raw.positions && typeof raw.positions === "object" ? raw.positions : {},
    notes: cleanNotes(raw.notes),
  }
}

export type PasteResult = {
  graph: AutomationGraph
  positions: Positions
  notes: Note[]
  /** Ids of everything that was pasted, to select it. */
  pasted: string[]
}

/** Adds a copy of the payload, shifted by `offset`. Ids and names are made unique; wires between the pasted nodes are kept. */
export function pasteInto(
  graph: AutomationGraph,
  positions: Positions,
  notes: Note[],
  payload: ClipboardPayload,
  offset: Point
): PasteResult {
  let next: AutomationGraph = graph
  const renamed = new Map<string, string>()
  const placed: Positions = { ...positions }
  const pasted: string[] = []

  for (const source of payload.nodes) {
    const id = uniqueId(next, source.id.replace(/_\d+$/, "") || source.type)
    const name = uniqueName(next, source.name.replace(/ \d+$/, "") || source.type)
    const node: AutomationNode = { ...structuredClone(source), id, name }
    next = { ...next, nodes: [...next.nodes, node] }
    renamed.set(source.id, id)
    pasted.push(id)
    const at = payload.positions[source.id]
    if (at) placed[id] = { x: at.x + offset.x, y: at.y + offset.y }
  }

  next = {
    ...next,
    connections: [
      ...next.connections,
      ...payload.connections.map((c) => ({ ...c, source: renamed.get(c.source)!, target: renamed.get(c.target)! })),
    ],
  }

  if (payload.attachments?.length) {
    next.attachments = [
      ...next.attachments ?? [],
      ...payload.attachments.map((wire) => ({ ...wire, source: renamed.get(wire.source)!, target: renamed.get(wire.target)! })),
    ]
  }
  const addedNotes = payload.notes.map((n) => ({ ...n, id: newNoteId(), x: n.x + offset.x, y: n.y + offset.y }))
  pasted.push(...addedNotes.map((n) => n.id))

  return { graph: next, positions: placed, notes: [...notes, ...addedNotes], pasted }
}

export { isNoteId }
