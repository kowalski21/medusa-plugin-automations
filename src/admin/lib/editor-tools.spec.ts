import "../../nodes"
import { validateGraph } from "../../runner"
import type { AutomationGraph } from "../../types"
import { fileNameFor, parseFile, toCreateBody, toFile } from "./automation-file"
import { copySelection, parseClipboard, pasteInto } from "./clipboard"
import { EditHistory } from "./edit-history"
import { cleanNotes, newNote, isNoteId } from "./notes"
import { TEMPLATES } from "./templates"

const graph: AutomationGraph = {
  nodes: [
    { id: "trigger", name: "Trigger", type: "trigger" },
    { id: "a", name: "Fetch", type: "set", parameters: { values: { x: 1 } } },
    { id: "b", name: "Show", type: "log" },
  ],
  connections: [
    { source: "trigger", target: "a" },
    { source: "a", target: "b" },
  ],
}
const positions = { trigger: { x: 0, y: 0 }, a: { x: 100, y: 0 }, b: { x: 200, y: 0 } }

describe("EditHistory", () => {
  it("undoes and redoes whole states", () => {
    const h = new EditHistory<number>()
    h.checkpoint(1)
    h.checkpoint(2)
    expect(h.undo(3)).toBe(2)
    expect(h.undo(2)).toBe(1)
    expect(h.undo(1)).toBeUndefined()
    expect(h.redo(1)).toBe(2)
    expect(h.canRedo).toBe(true)
  })

  it("a new change clears what could be redone", () => {
    const h = new EditHistory<number>()
    h.checkpoint(1)
    h.undo(2)
    h.checkpoint(5)
    expect(h.canRedo).toBe(false)
  })

  it("joins quick changes under one key into one step", () => {
    const h = new EditHistory<string>(100, 800)
    h.checkpoint("a", "typing", 0)
    h.checkpoint("ab", "typing", 300)
    h.checkpoint("abc", "typing", 600)
    h.checkpoint("abcd", "typing", 2000) // a pause: a new step
    expect(h.undo("abcde")).toBe("abcd")
    expect(h.undo("abcd")).toBe("a")
    expect(h.undo("a")).toBeUndefined()
  })

  it("keeps at most the limit", () => {
    const h = new EditHistory<number>(3)
    for (let i = 0; i < 10; i++) h.checkpoint(i)
    let n = 0
    let cur = 10
    while (h.undo(cur) !== undefined) n++
    expect(n).toBe(3)
  })
})

describe("copy and paste", () => {
  it("copies chosen nodes and the wires between them, never the trigger", () => {
    const payload = copySelection(graph, positions, [], ["trigger", "a", "b"])!
    expect(payload.nodes.map((n) => n.id)).toEqual(["a", "b"])
    expect(payload.connections).toEqual([{ source: "a", target: "b" }])
    expect(copySelection(graph, positions, [], ["trigger"])).toBeNull()
  })

  it("pastes with new ids and names, remapped wires and an offset", () => {
    const payload = copySelection(graph, positions, [], ["a", "b"])!
    const result = pasteInto(graph, positions, [], payload, { x: 40, y: 40 })
    expect(result.graph.nodes).toHaveLength(5)
    const names = result.graph.nodes.map((n) => n.name)
    expect(new Set(names).size).toBe(5)
    expect(new Set(result.graph.nodes.map((n) => n.id)).size).toBe(5)
    expect(result.pasted).toHaveLength(2)
    const [pa, pb] = result.pasted
    expect(result.graph.connections).toContainEqual({ source: pa, target: pb })
    expect(result.positions[pa]).toEqual({ x: 140, y: 40 })
    // pasting again keeps everything unique
    const again = pasteInto(result.graph, result.positions, result.notes, payload, { x: 80, y: 80 })
    expect(new Set(again.graph.nodes.map((n) => n.name)).size).toBe(7)
  })

  it("round-trips through text and ignores other clipboard content", () => {
    const note = newNote({ x: 5, y: 5 })
    const payload = copySelection(graph, positions, [note], ["a", note.id])!
    const parsed = parseClipboard(JSON.stringify(payload))!
    expect(parsed.nodes).toHaveLength(1)
    expect(parsed.notes).toHaveLength(1)
    const pasted = pasteInto(graph, positions, [], parsed, { x: 10, y: 10 })
    expect(pasted.notes[0].id).not.toBe(note.id)
    expect(isNoteId(pasted.notes[0].id)).toBe(true)
    expect(parseClipboard("hello")).toBeNull()
    expect(parseClipboard('{"kind":"other"}')).toBeNull()
  })
})

describe("notes", () => {
  it("drops what is malformed and clamps sizes", () => {
    const notes = cleanNotes([{ id: "x", x: "a", w: 1, h: 1, text: 5, color: "red" }, null, "s"])
    expect(notes).toHaveLength(1)
    expect(notes[0]).toMatchObject({ x: 0, w: 140, h: 80, text: "", color: "yellow" })
    expect(isNoteId(notes[0].id)).toBe(true)
    expect(cleanNotes(undefined)).toEqual([])
  })
})

describe("export and import", () => {
  const automation = {
    name: "My flow",
    description: "d",
    trigger_type: "event",
    trigger_event: "order.placed",
    execution_mode: "simple",
    variables: { a: 1 },
    graph,
    id: "auto_1",
    webhook_token: "secret",
    error_automation_id: "auto_2",
    is_active: true,
  }

  it("leaves out what belongs to this install", () => {
    const text = JSON.stringify(toFile(automation as any, positions, [newNote({ x: 0, y: 0 })]))
    expect(text).not.toContain("auto_1")
    expect(text).not.toContain("secret")
    expect(text).not.toContain("auto_2")
  })

  it("imports what it exported, as an inactive automation", () => {
    const parsed = parseFile(JSON.stringify(toFile(automation as any, positions)))
    if (!("file" in parsed)) throw new Error(parsed.error)
    const body = toCreateBody(parsed.file)
    expect(body).toMatchObject({ name: "My flow", is_active: false, trigger_event: "order.placed", variables: { a: 1 } })
    expect(body.metadata).toEqual({ layout: positions })
    expect(toCreateBody(parsed.file, "Other").name).toBe("Other")
  })

  it("explains what is wrong with a bad file", () => {
    expect(parseFile("nope")).toEqual({ error: "This is not valid JSON" })
    expect((parseFile("{}") as any).error).toMatch(/not an exported automation/)
    const f = toFile(automation as any)
    expect((parseFile(JSON.stringify({ ...f, graph: { nodes: [], connections: [] } })) as any).error).toMatch(/no trigger/)
    expect((parseFile(JSON.stringify({ ...f, trigger_type: "x" })) as any).error).toMatch(/trigger type/)
  })

  it("carries several triggers, with their filters, but not a schedule's next time", () => {
    const multi = {
      ...automation,
      triggers: [
        { id: "a", type: "event", event: "order.placed", filter: "$json.total > 100" },
        { id: "b", type: "cron", cron: "0 9 * * *", timezone: "UTC", next_run_at: "2026-01-01T09:00:00.000Z" },
        { id: "c", type: "webhook" },
      ],
    }
    const text = JSON.stringify(toFile(multi as any))
    expect(text).not.toContain("next_run_at")
    const parsed = parseFile(text)
    if (!("file" in parsed)) throw new Error(parsed.error)
    expect(parsed.file.triggers).toHaveLength(3)
    expect(toCreateBody(parsed.file).triggers?.[0]).toMatchObject({ filter: "$json.total > 100" })
    // one trigger needs no list: the single fields say it
    expect(JSON.parse(JSON.stringify(toFile(automation as any))).triggers).toBeUndefined()
  })

  it("names the file after the automation", () => {
    expect(fileNameFor("My flow! #1")).toBe("my-flow-1.automation.json")
    expect(fileNameFor("!!!")).toBe("automation.automation.json")
  })
})

describe("templates", () => {
  it.each(TEMPLATES.map((t) => [t.id, t] as const))("%s is a valid automation", (_, template) => {
    const parsed = parseFile(JSON.stringify(template.file))
    if (!("file" in parsed)) throw new Error(parsed.error)
    expect(validateGraph(parsed.file.graph, { mode: parsed.file.execution_mode, checkParameters: true })).toEqual([])
    // every node has a place on the canvas
    for (const node of parsed.file.graph.nodes) expect(parsed.file.layout?.[node.id]).toBeDefined()
  })

  it("has unique ids", () => {
    expect(new Set(TEMPLATES.map((t) => t.id)).size).toBe(TEMPLATES.length)
  })
})
