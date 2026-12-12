import "../../nodes"
import { outputsOf } from "../../nodes/outputs"
import { AutomationGraph } from "../../types"
import { executeGraph, validateGraph } from ".."

const cases = [
  { name: "eu", equals: "DE" },
  { name: "us", equals: "US" },
  { name: "big", equals: 100 },
]

const graph = (value: unknown, extra: Partial<AutomationGraph> = {}): AutomationGraph => ({
  nodes: [
    { id: "t", name: "Trigger", type: "trigger" },
    { id: "sw", name: "Region", type: "switch", parameters: { value, cases } },
    { id: "a", name: "EU", type: "set", parameters: { values: { went: "eu" } } },
    { id: "b", name: "US", type: "set", parameters: { values: { went: "us" } } },
    { id: "c", name: "Other", type: "set", parameters: { values: { went: "default" } } },
  ],
  connections: [
    { source: "t", target: "sw" },
    { source: "sw", target: "a", output: "eu" },
    { source: "sw", target: "b", output: "us" },
    { source: "sw", target: "c", output: "default" },
  ],
  ...extra,
})

const run = (g: AutomationGraph, data: unknown, container: any = {}) =>
  executeGraph({ graph: g, trigger: { type: "manual", data }, automation: { id: "a", name: "A" }, runId: "r", container })

const went = (result: Awaited<ReturnType<typeof run>>) =>
  result.node_runs.filter((n) => n.node_type === "set").map((n) => (n.output as any).went)

describe("outputsOf", () => {
  it("takes outputs from the cases, plus the fixed ones", () => {
    const source = { outputs: ["default"], outputsFrom: { parameter: "cases", field: "name", always: ["default"] } }
    expect(outputsOf(source, { cases })).toEqual(["eu", "us", "big", "default"])
    expect(outputsOf(source, { cases: [{ name: "a" }, { name: "a" }, { name: "" }, {}] })).toEqual(["a", "default"])
    expect(outputsOf(source, {})).toEqual(["default"])
    expect(outputsOf({ outputs: ["true", "false"] })).toEqual(["true", "false"])
    expect(outputsOf({})).toEqual(["main"])
  })
})

describe("switch node", () => {
  it("follows the first matching case, or default", async () => {
    expect(went(await run(graph("={{ $json.country }}"), { country: "DE" }))).toEqual(["eu"])
    expect(went(await run(graph("={{ $json.country }}"), { country: "US" }))).toEqual(["us"])
    expect(went(await run(graph("={{ $json.country }}"), { country: "FR" }))).toEqual(["default"])
  })

  it("compares strictly: 100 is not \"100\"", async () => {
    expect(went(await run(graph("={{ $json.n }}"), { n: 100 }))).toEqual([])
    const withBig = graph("={{ $json.n }}")
    withBig.connections.push({ source: "sw", target: "a", output: "big" })
    expect(went(await run(withBig, { n: 100 }))).toEqual(["eu"])
    expect(went(await run(withBig, { n: "100" }))).toEqual(["default"])
  })

  it("passes its input on unchanged", async () => {
    const result = await run(graph("x"), { country: "DE" })
    expect(result.node_runs[1].output).toEqual({ country: "DE" })
  })

  it("is checked when saving", () => {
    const node = (parameters: Record<string, unknown>): AutomationGraph => ({
      nodes: [
        { id: "t", name: "Trigger", type: "trigger" },
        { id: "n", name: "Node", type: "switch", parameters },
      ],
      connections: [{ source: "t", target: "n" }],
    })
    expect(validateGraph(node({ value: 1, cases: [] }))).toEqual(['Node "Node" (switch): add at least one case'])
    expect(validateGraph(node({ value: 1, cases: [{ name: "a" }, { name: "a" }] }))[0]).toContain('"a" is used twice')
    expect(validateGraph(node({ value: 1, cases: [{ name: "default" }] }))[0]).toContain("reserved")
    expect(validateGraph(node({ value: 1, cases: [{ name: " " }] }))[0]).toContain("is required")
    expect(validateGraph(node({ value: 1, cases: [{ name: "a", equals: 1 }] }))).toEqual([])
  })

  it("refuses a wire from an output the cases no longer have", () => {
    const g = graph("x")
    g.nodes[1].parameters = { value: "x", cases: [{ name: "eu", equals: "DE" }] }
    const errors = validateGraph(g)
    expect(errors).toHaveLength(1)
    expect(errors[0]).toContain('has no output "us"')
    // while running, a leftover wire is only never followed
    expect(validateGraph(g, { checkParameters: false })).toEqual([])
  })
})

describe("wires from outputs a node does not have", () => {
  it("refuses a wire out of a stop node", () => {
    const g: AutomationGraph = {
      nodes: [
        { id: "t", name: "Trigger", type: "trigger" },
        { id: "s", name: "Stop", type: "stop" },
        { id: "n", name: "Next", type: "set", parameters: { values: {} } },
      ],
      connections: [{ source: "t", target: "s" }, { source: "s", target: "n" }],
    }
    expect(validateGraph(g)).toEqual(['Node "Stop" has no outputs, so nothing can follow it'])
  })

  it("refuses an if wire that is not true or false", () => {
    const g: AutomationGraph = {
      nodes: [
        { id: "t", name: "Trigger", type: "trigger" },
        { id: "i", name: "Check", type: "if", parameters: { condition: true } },
        { id: "n", name: "Next", type: "set", parameters: { values: {} } },
      ],
      connections: [{ source: "t", target: "i" }, { source: "i", target: "n" }],
    }
    expect(validateGraph(g)[0]).toContain('has no output "main"; it has "true", "false"')
  })
})

describe("stop node", () => {
  const stopGraph = (parameters: Record<string, unknown>): AutomationGraph => ({
    nodes: [
      { id: "t", name: "Trigger", type: "trigger" },
      { id: "s", name: "Stop", type: "stop", parameters },
    ],
    connections: [{ source: "t", target: "s" }],
  })

  it("ends the path as a success, logging its message", async () => {
    const result = await run(stopGraph({ message: "nothing to do" }), { a: 1 })
    expect(result.status).toBe("success")
    expect(result.node_runs[1].logs).toEqual(["nothing to do"])
  })

  it("fails the run with its message", async () => {
    const result = await run(stopGraph({ fail: true, message: "no customer" }), {})
    expect(result.status).toBe("failed")
    expect(result.error).toBe('Node "Stop" failed: no customer')
  })

  it("needs a reason to fail", () => {
    expect(validateGraph(stopGraph({ fail: true }))).toEqual(['Node "Stop" (stop): parameters.message: say why the run fails'])
    expect(validateGraph(stopGraph({ fail: true, message: "x" }))).toEqual([])
  })
})

describe("emit_event node", () => {
  const emitGraph = (parameters: Record<string, unknown>): AutomationGraph => ({
    nodes: [
      { id: "t", name: "Trigger", type: "trigger" },
      { id: "e", name: "Emit", type: "emit_event", parameters },
    ],
    connections: [{ source: "t", target: "e" }],
  })

  it("emits the event with the given payload, or the input, and passes the input on", async () => {
    const emitted: any[] = []
    const container = { resolve: () => ({ emit: async (e: any) => emitted.push(e) }) }
    const withData = await run(emitGraph({ name: "x.done", data: { ok: true } }), { id: 1 }, container)
    const bare = await run(emitGraph({ name: "x.done" }), { id: 2 }, container)
    expect(emitted).toEqual([{ name: "x.done", data: { ok: true } }, { name: "x.done", data: { id: 2 } }])
    expect(withData.node_runs[1].output).toEqual({ id: 1 })
    expect(bare.status).toBe("success")
  })

  it("refuses to emit the event that started the run", async () => {
    const result = await executeGraph({
      graph: emitGraph({ name: "order.placed" }),
      trigger: { type: "event", name: "order.placed", data: {} },
      automation: { id: "a", name: "A" },
      runId: "r",
      container: { resolve: () => ({ emit: async () => undefined }) } as any,
    })
    expect(result.status).toBe("failed")
    expect(result.error).toContain("would start itself again")
  })

  it("checks the name when saving", () => {
    expect(validateGraph(emitGraph({ name: "bad name!" }))[0]).toContain("parameters.name")
    expect(validateGraph(emitGraph({ name: "={{ $json.event }}" }))).toEqual([])
    expect(validateGraph(emitGraph({}))[0]).toContain("is required")
  })
})

describe("query node", () => {
  it("reads with Query, clamps the page size and outputs data and count", async () => {
    const calls: any[] = []
    const container = {
      resolve: () => ({
        graph: async (args: any) => {
          calls.push(args)
          return { data: [{ id: "c1" }, { id: "c2" }], metadata: { count: 7 } }
        },
      }),
    }
    const g: AutomationGraph = {
      nodes: [
        { id: "t", name: "Trigger", type: "trigger" },
        {
          id: "q",
          name: "Customers",
          type: "query",
          parameters: { entity: "customer", fields: ["id", "email"], filters: { email: "={{ $json.email }}" }, limit: 5, order: { created_at: "DESC" } },
        },
      ],
      connections: [{ source: "t", target: "q" }],
    }
    const result = await run(g, { email: "a@b.test" }, container)
    expect(result.node_runs[1].output).toEqual({ data: [{ id: "c1" }, { id: "c2" }], count: 7 })
    expect(calls[0]).toEqual({
      entity: "customer",
      fields: ["id", "email"],
      filters: { email: "a@b.test" },
      pagination: { take: 5, skip: 0, order: { created_at: "DESC" } },
    })
  })

  it("is checked when saving", () => {
    const q = (parameters: Record<string, unknown>): AutomationGraph => ({
      nodes: [{ id: "t", name: "Trigger", type: "trigger" }, { id: "q", name: "Q", type: "query", parameters }],
      connections: [{ source: "t", target: "q" }],
    })
    expect(validateGraph(q({}))[0]).toContain("entity: is required")
    expect(validateGraph(q({ entity: "order", limit: 5000 }))[0]).toContain("limit")
    expect(validateGraph(q({ entity: "order", offset: -1 }))[0]).toContain("offset")
    expect(validateGraph(q({ entity: "order", limit: 10, order: { created_at: "DESC" } }))).toEqual([])
    expect(validateGraph(q({ entity: "order", order: { created_at: "SIDEWAYS" } }))[0]).toContain("order")
  })
})

describe("metadata node", () => {
  const meta = (parameters: Record<string, unknown>): AutomationGraph => ({
    nodes: [{ id: "t", name: "Trigger", type: "trigger" }, { id: "m", name: "Meta", type: "metadata", parameters }],
    connections: [{ source: "t", target: "m" }],
  })

  it("is checked when saving", () => {
    expect(validateGraph(meta({ operation: "get", entity: "customer", id: "c1" }))).toEqual([])
    expect(validateGraph(meta({ operation: "set", entity: "customer", id: "c1" }))[0]).toContain("at least one key")
    expect(validateGraph(meta({ operation: "set", entity: "customer", id: "c1", values: { vip: true } }))).toEqual([])
    expect(validateGraph(meta({ operation: "get", entity: "cart", id: "c1" }))[0]).toContain("entity")
    expect(validateGraph(meta({ operation: "get", entity: "customer" }))[0]).toContain("id: is required")
  })

  it("covers inventory items, for flags such as \"already reported low\"", async () => {
    expect(validateGraph(meta({ operation: "set", entity: "inventory_item", id: "iitem_1", values: { low_stock_alerted_at: null } }))).toEqual([])
    const container = { resolve: () => ({ graph: async () => ({ data: [{ id: "iitem_1", metadata: { low_stock_alerted_at: "2026-11-25" } }] }) }) }
    const result = await run(meta({ operation: "get", entity: "inventory_item", id: "iitem_1" }), {}, container)
    expect(result.node_runs[1].output).toEqual({ id: "iitem_1", entity: "inventory_item", metadata: { low_stock_alerted_at: "2026-11-25" } })
  })

  it("reads metadata with Query", async () => {
    const container = { resolve: () => ({ graph: async () => ({ data: [{ id: "c1", metadata: { tier: "gold" } }] }) }) }
    const result = await run(meta({ operation: "get", entity: "customer", id: "c1" }), {}, container)
    expect(result.node_runs[1].output).toEqual({ id: "c1", entity: "customer", metadata: { tier: "gold" } })
  })

  it("fails when the record does not exist", async () => {
    const container = { resolve: () => ({ graph: async () => ({ data: [] }) }) }
    const result = await run(meta({ operation: "get", entity: "customer", id: "nope" }), {}, container)
    expect(result.error).toContain('customer "nope" was not found')
  })
})
