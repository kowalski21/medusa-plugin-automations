import type { AutomationGraph } from "../../../types"
import { buildScope, codeStart, completionsAt, sampleFromSchema } from "../expression-scope"

const graph: AutomationGraph = {
  nodes: [
    { id: "t", name: "Trigger", type: "trigger" },
    { id: "mk", name: "Make", type: "set", parameters: { values: { total: "=1", label: "x" } } },
    { id: "cc", name: "Create customers", type: "workflow:create-customers" },
    { id: "use", name: "Use", type: "set" },
  ],
  connections: [
    { source: "t", target: "mk" },
    { source: "mk", target: "cc" },
    { source: "cc", target: "use" },
  ],
}

const outputs = new Map([
  [
    "create-customers",
    {
      output: { type: "array", items: { $ref: "#/definitions/Customer" } },
      definitions: { Customer: { type: "object", properties: { id: { type: "string" }, email: { type: "string" } } } },
    },
  ],
])

const labels = (r: ReturnType<typeof completionsAt>) => r?.items.map((i) => i.label) ?? []

describe("sampleFromSchema", () => {
  it("builds a value with the schema's shape", () => {
    expect(
      sampleFromSchema(
        { type: "object", properties: { a: { type: "string" }, b: { type: "array", items: { type: "number" } }, c: { anyOf: [{ type: "null" }, { type: "boolean" }] } } },
        {}
      )
    ).toEqual({ a: "", b: [0], c: false })
  })
})

describe("buildScope", () => {
  it("guesses a set node's fields and a workflow's result", () => {
    const afterSet = buildScope({ graph, nodeId: "cc", workflowOutputs: outputs })
    expect(afterSet.json).toEqual({ value: { total: "", label: "" }, source: "schema" })
    const afterWorkflow = buildScope({ graph, nodeId: "use", workflowOutputs: outputs })
    expect(afterWorkflow.json.value).toEqual([{ id: "", email: "" }])
  })

  it("prefers what the run really produced", () => {
    const now = new Date().toISOString()
    const scope = buildScope({
      graph,
      nodeId: "use",
      workflowOutputs: outputs,
      run: {
        trigger: { type: "manual", data: { id: "order_1" } },
        node_runs: {
          items: [{ node_id: "cc", node_name: "Create customers", node_type: "workflow:create-customers", status: "success", input: {}, output: [{ id: "cus_1", extra: true }], started_at: now, finished_at: now }],
        },
      },
    })
    expect(scope.json).toEqual({ value: [{ id: "cus_1", extra: true }], source: "run" })
    expect(scope.nodes.get("Trigger")).toEqual({ value: { id: "order_1" }, source: "run" })
    expect(scope.nodes.has("Use")).toBe(false)
  })

  it("passes the previous output through an if node", () => {
    const g: AutomationGraph = {
      nodes: [...graph.nodes, { id: "iff", name: "Check", type: "if" }, { id: "end", name: "End", type: "set" }],
      connections: [...graph.connections, { source: "mk", target: "iff" }, { source: "iff", target: "end", output: "true" }],
    }
    expect(buildScope({ graph: g, nodeId: "end", workflowOutputs: outputs }).json.value).toEqual({ total: "", label: "" })
  })

  it("does not loop on a cycle", () => {
    const g: AutomationGraph = {
      nodes: [{ id: "t", name: "T", type: "trigger" }, { id: "a", name: "A", type: "if" }, { id: "b", name: "B", type: "if" }],
      connections: [{ source: "t", target: "a" }, { source: "a", target: "b" }, { source: "b", target: "a" }],
    }
    expect(() => buildScope({ graph: g, nodeId: "a", workflowOutputs: new Map() })).not.toThrow()
  })
})

describe("completionsAt", () => {
  const scope = buildScope({ graph, nodeId: "cc", workflowOutputs: outputs, variables: { threshold: 5 } })
  const at = (text: string) => completionsAt(text, text.length, scope)

  it("only answers inside {{ }}", () => {
    expect(codeStart("=Hello {{ $js", 13)).toBe(9)
    expect(codeStart("=Hello {{ $json }} and $js", 26)).toBe(-1)
    expect(at("=plain $json.")).toBeNull()
    expect(at("=Hello {{ $js")?.items.map((i) => i.label)).toEqual(["$json"])
  })

  it("offers the names at the start of an expression", () => {
    expect(labels(at("={{ "))).toEqual(expect.arrayContaining(["$json", "$trigger", "$vars", "$('", "Math"]))
    expect(labels(at("={{ $"))).toContain("$now")
    expect(labels(at("={{ $v"))).toEqual(["$vars"])
    expect(labels(at("={{ 1 + "))).toContain("$json")
  })

  it("offers the fields of $json, then of what is inside", () => {
    expect(labels(at("={{ $json."))).toEqual(expect.arrayContaining(["total", "label", "keys", "hasField"]))
    expect(labels(at("={{ $json.to"))).toEqual(["total"])
    expect(labels(at("={{ $json.label.")).slice(0, 3)).toEqual(["toUpperCase", "toLowerCase", "trim"])
    expect(labels(at("={{ $vars."))).toContain("threshold")
    expect(labels(at("={{ $json?.to"))).toEqual(["total"])
  })

  it("replaces only the word being typed", () => {
    const text = "={{ $json.to"
    expect(completionsAt(text, text.length, scope)).toMatchObject({ from: text.length - 2, to: text.length })
  })

  it("walks lists", () => {
    const later = buildScope({ graph, nodeId: "use", workflowOutputs: outputs })
    const text = "={{ $json[0]."
    expect(labels(completionsAt(text, text.length, later))).toEqual(expect.arrayContaining(["id", "email"]))
    expect(labels(completionsAt("={{ $json.", 10, later))).toEqual(expect.arrayContaining(["length", "map", "first"]))
  })

  it("completes node names and their output", () => {
    expect(labels(at("={{ $('"))).toEqual(expect.arrayContaining(["Trigger", "Make"]))
    expect(labels(at("={{ $('Ma"))).toEqual(["Make"])
    expect(at("={{ $('Ma")?.items[0].insert).toBe("Make')")
    expect(labels(at("={{ $('Make')."))).toEqual(["json"])
    expect(labels(at("={{ $('Make').json."))).toEqual(expect.arrayContaining(["total", "label"]))
  })

  it("completes inside namespaces and stays quiet when it cannot know", () => {
    expect(labels(at("={{ Math.r"))).toEqual(["round", "random"])
    expect(labels(at("={{ $json.nothing."))).toEqual([])
    expect(at("={{ foo.ba")).toBeNull()
    expect(at('={{ "text')).toBeNull()
  })
})


it("uses an iteration's input and metadata when editing the first body node", () => {
  const loopGraph: AutomationGraph = {
    nodes: [{ id: "t", name: "Trigger", type: "trigger" }, { id: "l", name: "Loop", type: "loop" }, { id: "b", name: "Body", type: "set" }],
    connections: [{ source: "t", target: "l" }, { source: "l", target: "b", output: "loop" }],
  }
  const scope = buildScope({ graph: loopGraph, nodeId: "b", workflowOutputs: new Map(), run: {
    trigger: { type: "automation", data: { order: "o1" }, loop: { parent_run_id: "r", node_id: "l", index: 1, total: 3 } },
    node_runs: { items: [] },
  } })
  expect(scope.json).toEqual({ value: { order: "o1" }, source: "run" })
  expect(scope.loop?.value).toMatchObject({ index: 1, total: 3 })
  const reference = "={{ $loop."
  expect(labels(completionsAt(reference, reference.length, scope))).toEqual(expect.arrayContaining(["index", "total", "parent_run_id", "node_id"]))
})
