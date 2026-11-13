
describe("inFlight", () => {
  const { inFlight } = require("./run-status")
  const done = (node_id: string, branch?: string) =>
    ({ node_id, status: "success", branch, node_name: node_id, node_type: "set", input: {}, started_at: "", finished_at: "" })
  const connections = [
    { source: "t", target: "a" },
    { source: "a", target: "b", output: "true" },
    { source: "a", target: "c", output: "false" },
  ]

  it("starts at the node nothing leads to", () => {
    const { nodes, edges } = inFlight(connections, ["t", "a", "b", "c"], new Map())
    expect([...nodes]).toEqual(["t"])
    expect(edges.size).toBe(0)
  })

  it("moves along the wire the finished node left by", () => {
    const latest = new Map([["t", done("t")], ["a", done("a", "true")]])
    const { nodes, edges } = inFlight(connections, ["t", "a", "b", "c"], latest)
    expect(nodes.size).toBe(0)
    expect([...edges]).toEqual([connections[1]])
  })
})
