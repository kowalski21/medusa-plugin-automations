import { describeDiff, diffGraphs } from "../graph-diff"
import type { AutomationGraph } from "../../types"

const base: AutomationGraph = {
  nodes: [
    { id: "t", name: "Trigger", type: "trigger" },
    { id: "a", name: "Check", type: "if", parameters: { condition: "=1" } },
    { id: "b", name: "Big", type: "set", parameters: { values: { x: 1 } } },
  ],
  connections: [
    { source: "t", target: "a" },
    { source: "a", target: "b", output: "true" },
  ],
}

describe("diffGraphs", () => {
  it("finds nothing between a graph and itself, whatever the key order", () => {
    const same = JSON.parse(JSON.stringify(base))
    same.nodes[1] = { type: "if", parameters: { condition: "=1" }, name: "Check", id: "a" }
    const diff = diffGraphs(base, same)
    expect(describeDiff(diff)).toBe("")
  })

  it("reports added, removed and changed nodes and connections", () => {
    const next: AutomationGraph = {
      nodes: [
        base.nodes[0],
        { ...base.nodes[1], parameters: { condition: "=2" } },
        { id: "c", name: "Notify", type: "http_request" },
      ],
      connections: [{ source: "t", target: "a" }, { source: "a", target: "c", output: "true" }],
    }
    const diff = diffGraphs(base, next)
    expect(diff).toEqual({
      added_nodes: ["Notify"],
      removed_nodes: ["Big"],
      changed_nodes: ["Check"],
      added_connections: 1,
      removed_connections: 1,
    })
    expect(describeDiff(diff)).toBe("+1 node, −1 node, 1 changed, +1 connection, −1 connection")
  })

  it("treats a rename as a change and a connection on another output as new", () => {
    const next: AutomationGraph = {
      nodes: base.nodes.map((n) => (n.id === "b" ? { ...n, name: "Large" } : n)),
      connections: [{ source: "t", target: "a" }, { source: "a", target: "b", output: "false" }],
    }
    const diff = diffGraphs(base, next)
    expect(diff.changed_nodes).toEqual(["Large"])
    expect(diff.added_connections).toBe(1)
    expect(diff.removed_connections).toBe(1)
  })

  it("counts every node of a first version as added", () => {
    expect(diffGraphs(null, base).added_nodes).toEqual(["Trigger", "Check", "Big"])
  })
})
