import { validateGraph } from "../validate-graph"
import type { AutomationGraph } from "../../types"

const graphWith = (node: Record<string, unknown>): AutomationGraph => ({
  nodes: [
    { id: "t", name: "Trigger", type: "trigger" },
    { id: "n", name: "Node", ...node } as any,
  ],
  connections: [{ source: "t", target: "n" }],
})

describe("validateGraph: settings of built-in nodes", () => {
  it("requires an if condition", () => {
    expect(validateGraph(graphWith({ type: "if", parameters: {} }))).toEqual([
      'Node "Node" (if): parameters.condition: is required',
    ])
    expect(validateGraph(graphWith({ type: "if", parameters: { condition: "={{ $json.a > 1 }}" } }))).toEqual([])
    expect(validateGraph(graphWith({ type: "if", parameters: { condition: false } }))).toEqual([])
  })

  it("refuses unknown fields and wrong types", () => {
    const errors = validateGraph(
      graphWith({ type: "http_request", parameters: { url: "https://x.test", methd: "GET", timeout_ms: "slow" } })
    )
    expect(errors).toEqual([
      'Node "Node" (http_request): parameters.methd: is not a known field',
      'Node "Node" (http_request): parameters.timeout_ms: expected number',
    ])
  })

  it("accepts an expression anywhere, and checks the method list", () => {
    expect(
      validateGraph(graphWith({ type: "http_request", parameters: { url: "=https://{{ $json.host }}", method: "=POST", timeout_ms: "={{ 5000 }}" } }))
    ).toEqual([])
    expect(validateGraph(graphWith({ type: "http_request", parameters: { url: "https://x.test", method: "FETCH" } }))[0]).toContain(
      "parameters.method: must be one of"
    )
  })

  it("checks values of set and missing parameters", () => {
    expect(validateGraph(graphWith({ type: "set" }))).toEqual([])
    expect(validateGraph(graphWith({ type: "set", parameters: { values: "x" } }))).toEqual([
      'Node "Node" (set): parameters.values: expected object',
    ])
    expect(validateGraph(graphWith({ type: "run_workflow", parameters: {} }))).toEqual([
      'Node "Node" (run_workflow): parameters.workflow_id: is required',
    ])
  })

  it("leaves nodes without a schema alone and can skip the check", () => {
    expect(validateGraph(graphWith({ type: "if", parameters: {} }), { checkParameters: false })).toEqual([])
  })
})

describe("validateGraph: wait node", () => {
  const check = (parameters: Record<string, unknown>) =>
    validateGraph(graphWith({ type: "wait", parameters }), { mode: "durable" })

  it("needs seconds or until", () => {
    expect(check({})).toEqual(['Node "Node" (wait): set seconds or until: the node does not know how long to wait'])
    expect(check({ seconds: "" })).toContain('Node "Node" (wait): set seconds or until: the node does not know how long to wait')
    expect(check({ seconds: 30 })).toEqual([])
    expect(check({ seconds: 0 })).toEqual([])
    expect(check({ until: "2026-12-01T09:00:00Z" })).toEqual([])
  })

  it("accepts expressions without evaluating them", () => {
    expect(check({ seconds: "={{ $json.minutes * 60 }}" })).toEqual([])
    expect(check({ until: "={{ $json.at }}" })).toEqual([])
  })

  it("refuses values that cannot work", () => {
    expect(check({ seconds: -5 })[0]).toContain("parameters.seconds")
    expect(check({ seconds: 99_999_999 })[0]).toContain("parameters.seconds")
    expect(check({ until: "tomorrow-ish" })[0]).toContain("parameters.until")
  })

  it("is not checked while running, where an expression result is what counts", () => {
    expect(validateGraph(graphWith({ type: "wait", parameters: {} }), { mode: "durable", checkParameters: false })).toEqual([])
  })
})

describe("fan-in semantics", () => {
  const graph: AutomationGraph = {
    nodes: [{ id: "t", name: "Trigger", type: "trigger" }, { id: "a", name: "A", type: "set" }, { id: "b", name: "B", type: "set" }, { id: "c", name: "C", type: "set" }],
    connections: [{ source: "t", target: "a" }, { source: "t", target: "b" }, { source: "a", target: "c" }, { source: "b", target: "c" }],
  }
  it.each(["simple", "durable"] as const)("requires an explicit merge in %s mode", (mode) => {
    expect(validateGraph(graph, { mode }).join()).toContain("multiple incoming sources")
    const joined = { ...graph, nodes: graph.nodes.map((node) => node.id === "c" ? { ...node, type: "merge" } : node) }
    expect(validateGraph(joined, { mode })).toEqual([])
  })
})
