import type { AutomationGraph } from "../../../types"
import {
  addConnection,
  addNode,
  connectionProblem,
  removeConnections,
  removeNodes,
  sameGraph,
  splitProblems,
  updateNode,
} from "../graph-edit"

const base = (): AutomationGraph => ({
  nodes: [
    { id: "trigger", name: "Trigger", type: "trigger" },
    { id: "check", name: "Check", type: "if", parameters: { condition: "=1" } },
  ],
  connections: [{ source: "trigger", target: "check" }],
})

describe("graph-edit", () => {
  it("adds a node with a unique id and name", () => {
    const first = addNode(base(), { type: "workflow:create-customers", label: "Create customers" })
    expect(first.node).toMatchObject({ id: "create_customers", name: "Create customers", parameters: {} })
    const second = addNode(first.graph, { type: "workflow:create-customers", label: "Create customers" })
    expect(second.node).toMatchObject({ id: "create_customers_2", name: "Create customers 2" })
    expect(second.graph.nodes).toHaveLength(4)
  })

  it("does not change the graph it was given", () => {
    const graph = base()
    addNode(graph, { type: "set", label: "Set" })
    expect(graph.nodes).toHaveLength(2)
  })

  it("removes a node together with its connections, but never the trigger", () => {
    const graph = removeNodes(base(), ["check"])
    expect(graph.nodes.map((n) => n.id)).toEqual(["trigger"])
    expect(graph.connections).toEqual([])
    expect(removeNodes(base(), ["trigger"]).nodes).toHaveLength(2)
  })

  it("connects nodes, leaving out the default output", () => {
    const graph = addNode(base(), { type: "set", label: "Set" })
    const a = addConnection(graph.graph, { source: "check", target: "set", output: "true" })
    expect(a.connections).toContainEqual({ source: "check", target: "set", output: "true" })
    const b = addConnection(graph.graph, { source: "check", target: "set", output: "main" })
    expect(b.connections).toContainEqual({ source: "check", target: "set" })
  })

  it("refuses bad connections", () => {
    const graph = base()
    expect(connectionProblem(graph, { source: "check", target: "check" })).toMatch(/itself/)
    expect(connectionProblem(graph, { source: "check", target: "trigger" })).toMatch(/trigger/)
    expect(connectionProblem(graph, { source: "trigger", target: "check" })).toMatch(/Already/)
    expect(connectionProblem(graph, { source: "trigger", target: "nope" })).toMatch(/Unknown/)
    expect(addConnection(graph, { source: "trigger", target: "check" })).toBe(graph)
  })

  it("allows the same pair on different outputs", () => {
    const graph = addNode(base(), { type: "set", label: "Set" }).graph
    const both = addConnection(
      addConnection(graph, { source: "check", target: "set", output: "true" }),
      { source: "check", target: "set", output: "false" }
    )
    expect(both.connections).toHaveLength(3)
  })

  it("removes connections by key", () => {
    expect(removeConnections(base(), ["trigger->check:main"]).connections).toEqual([])
  })

  it("updates one node", () => {
    const graph = updateNode(base(), "check", { name: "Big order" })
    expect(graph.nodes[1].name).toBe("Big order")
    expect(graph.nodes[0].name).toBe("Trigger")
  })

  it("compares graphs regardless of key order", () => {
    const a = base()
    const b = JSON.parse(JSON.stringify(a))
    b.nodes[1] = { type: "if", parameters: { condition: "=1" }, name: "Check", id: "check" }
    expect(sameGraph(a, b)).toBe(true)
    b.nodes[1].parameters.condition = "=2"
    expect(sameGraph(a, b)).toBe(false)
  })

  it("attaches server problems to the node they name", () => {
    const graph = base()
    const { byNode, general } = splitProblems(
      'Node "Check" (if): parameters.condition: required; Connection to unknown node "x"; An automation needs exactly one trigger node, found 0; Node id "check" is bad',
      graph
    )
    expect(byNode.get("check")).toHaveLength(2)
    expect(general).toEqual([
      'Connection to unknown node "x"',
      "An automation needs exactly one trigger node, found 0",
    ])
  })
})
