import "../../nodes"
import { loopScopes } from "../loop-scopes"
import { validateGraph } from "../validate-graph"
import type { AutomationGraph } from "../../types"

const graph: AutomationGraph = {
  nodes: [{ id: "t", name: "Trigger", type: "trigger" }, { id: "l", name: "Each", type: "loop" },
    { id: "b", name: "Body", type: "set" }, { id: "e", name: "End", type: "loop_end" }, { id: "a", name: "After", type: "set" }],
  connections: [{ source: "t", target: "l" }, { source: "l", target: "b", output: "loop" }, { source: "b", target: "e" }, { source: "l", target: "a", output: "done" }],
}

describe("durable loop scopes", () => {
  it("extracts a child graph and leaves an acyclic parent", () => {
    expect(validateGraph(graph, { mode: "durable" })).toEqual([])
    const scopes = loopScopes(graph)
    expect(scopes.parent.nodes.map((n) => n.id)).toEqual(["t", "l", "a"])
    expect(scopes.bodies.get("l")!.nodes.map((n) => n.id)).toEqual(["t", "b", "e"])
    expect(scopes.bodies.get("l")!.connections).toEqual([{ source: "t", target: "b" }, { source: "b", target: "e" }])
  })
  it("rejects body expressions that read nodes outside the body", () => {
    const withRef = (value: string): AutomationGraph => ({
      ...graph,
      nodes: graph.nodes.map((n) => (n.id === "b" ? { ...n, parameters: { value } } : n)),
    })
    expect(loopScopes(withRef("={{ $('After').json.x }}")).errors.join()).toMatch(/outside the loop body/)
    expect(loopScopes(withRef('={{ $("After").json.x }}')).errors.join()).toMatch(/outside the loop body/)
    expect(loopScopes(withRef("={{ $('Trigger').json.x }}")).errors).toEqual([])
    expect(loopScopes(withRef("={{ $('Body').json.x }}")).errors).toEqual([])
  })
  it("requires an explicit end and rejects orphan ends", () => {
    expect(loopScopes({ ...graph, nodes: graph.nodes.filter((n) => n.id !== "e") }).errors.join()).toMatch(/exactly one Loop end/)
    expect(loopScopes({ ...graph, connections: graph.connections.filter((c) => c.target !== "e") }).errors.join()).toMatch(/must belong/)
  })
  it("rejects outside entry into a body", () => {
    expect(loopScopes({ ...graph, connections: [...graph.connections, { source: "t", target: "b" }] }).errors.join()).toMatch(/cannot enter/)
  })
  it("rejects an outgoing wire from the end", () => {
    expect(loopScopes({ ...graph, connections: [...graph.connections, { source: "e", target: "a" }] }).errors.join()).toMatch(/cannot leave/)
  })
  it("requires every branch to finish explicitly", () => {
    const branch = { ...graph, nodes: graph.nodes.map((n) => n.id === "b" ? { ...n, type: "if", parameters: { condition: true } } : n), connections: graph.connections.map((c) => c.source === "b" ? { ...c, output: "true" } : c) }
    expect(loopScopes(branch).errors.join()).toMatch(/output "false"/)
    expect(loopScopes({ ...branch, connections: [...branch.connections, { source: "b", target: "e", output: "false" }] }).errors).toEqual([])
  })
  it("rejects nested loops in the first release", () => {
    expect(loopScopes({ ...graph, nodes: graph.nodes.map((n) => n.id === "b" ? { ...n, type: "loop" } : n) }).errors.join()).toMatch(/nested loops/)
  })
  it("keeps Loop end out of simple mode", () => {
    expect(validateGraph(graph, { mode: "simple" }).join()).toMatch(/needs execution_mode durable/)
  })
  it("puts timeout and retry settings on body nodes", () => {
    expect(validateGraph({ ...graph, nodes: graph.nodes.map((n) => n.id === "l" ? { ...n, options: { timeout_seconds: 10 } } : n) }, { mode: "durable" }).join()).toMatch(/body nodes/)
  })
})
