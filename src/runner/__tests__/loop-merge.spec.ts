import "../../nodes"
import { registerNode } from "../../nodes"
import { AutomationGraph } from "../../types"
import { executeGraph } from ".."
import { validateGraph } from "../validate-graph"

const seen: unknown[] = []
registerNode({
  type: "test_collect",
  label: "Collect",
  execute: ({ input }) => {
    seen.push(input)
    return { output: { got: input } }
  },
})
registerNode({
  type: "test_boom_on",
  label: "Boom",
  execute: ({ input, parameters }) => {
    if (input === parameters.on) throw new Error("bad item")
    return { output: input }
  },
})

beforeEach(() => {
  seen.length = 0
})

const run = (graph: AutomationGraph, data: unknown, extra: any = {}) =>
  executeGraph({ graph, trigger: { type: "manual", data }, automation: { id: "x", name: "X" }, runId: "r", container: {} as any, ...extra })

const t = { id: "t", name: "Trigger", type: "trigger" }

describe("loop over items", () => {
  const graph: AutomationGraph = {
    nodes: [
      t,
      { id: "l", name: "Loop", type: "loop", parameters: { items: "={{ $json.orders }}" } },
      { id: "c", name: "Each", type: "test_collect" },
      { id: "d", name: "After", type: "test_collect" },
    ],
    connections: [
      { source: "t", target: "l" },
      { source: "l", target: "c", output: "loop" },
      { source: "c", target: "l" },
      { source: "l", target: "d", output: "done" },
    ],
  }

  it("runs the section once per item, then continues with what each pass made", async () => {
    const result = await run(graph, { orders: ["a", "b", "c"] })
    expect(result.status).toBe("success")
    expect(seen.slice(0, 3)).toEqual(["a", "b", "c"])
    expect(seen[3]).toEqual([{ got: "a" }, { got: "b" }, { got: "c" }])
    expect(result.node_runs.filter((n) => n.node_name === "Each")).toHaveLength(3)
    expect(result.node_runs.filter((n) => n.node_name === "Loop").map((n) => n.branch)).toEqual(["loop", "loop", "loop", "done"])
  })

  it("goes straight to done for an empty list", async () => {
    const result = await run(graph, { orders: [] })
    expect(result.status).toBe("success")
    expect(seen).toEqual([[]])
  })

  it("passes batches when asked", async () => {
    const batched: AutomationGraph = { ...graph, nodes: graph.nodes.map((n) => (n.id === "l" ? { ...n, parameters: { ...n.parameters, batch_size: 2 } } : n)) }
    await run(batched, { orders: [1, 2, 3] })
    expect(seen.slice(0, 2)).toEqual([[1, 2], [3]])
  })

  it("fails the run at the item that fails, naming the node", async () => {
    const failing: AutomationGraph = { ...graph, nodes: graph.nodes.map((n) => (n.id === "c" ? { id: "c", name: "Each", type: "test_boom_on", parameters: { on: "b" } } : n)) }
    const result = await run(failing, { orders: ["a", "b", "c"] })
    expect(result.status).toBe("failed")
    expect(result.error).toMatch(/Each.*bad item/)
  })

  it("stops a loop that is longer than the limit on node executions", async () => {
    const result = await run(graph, { orders: Array.from({ length: 50 }, (_, i) => i) }, { maxNodeExecutions: 20 })
    expect(result.status).toBe("failed")
    expect(result.error).toMatch(/Stopped after 20/)
  })

  it("raises the default execution limit for a long loop", async () => {
    const result = await run(graph, { orders: Array.from({ length: 1500 }, (_, i) => i) })
    expect(result.status).toBe("success")
  })

  it("explains when what it is given is not a list, and can run twice in one run (nested)", async () => {
    expect((await run(graph, { orders: 5 })).error).toMatch(/needs a list/)
    const nested: AutomationGraph = {
      nodes: [
        t,
        { id: "o", name: "Outer", type: "loop", parameters: { items: "={{ $json.groups }}" } },
        { id: "i", name: "Inner", type: "loop", parameters: {} },
        { id: "c", name: "Each", type: "test_collect" },
      ],
      connections: [
        { source: "t", target: "o" },
        { source: "o", target: "i", output: "loop" },
        { source: "i", target: "c", output: "loop" },
        { source: "c", target: "i" },
        { source: "i", target: "o", output: "done" },
      ],
    }
    const result = await run(nested, { groups: [[1, 2], [3]] })
    expect(result.status).toBe("success")
    expect(seen).toEqual([1, 2, 3])
  })

  it("requires Loop end in durable mode, and simple runs cannot be retried from the middle", async () => {
    expect(validateGraph(graph, { mode: "durable" }).join()).toMatch(/Loop end/)
    expect(validateGraph(graph, { mode: "simple" })).toEqual([])
    const failed = await run({ ...graph, nodes: graph.nodes.map((n) => (n.id === "c" ? { id: "c", name: "Each", type: "test_boom_on", parameters: { on: "b" } } : n)) }, { orders: ["a", "b"] })
    const retried = await run(graph, { orders: ["a"] }, { resume: failed.node_runs })
    expect(retried.error).toMatch(/cannot be retried from the failed node/)
  })
})

describe("simple loop wiring", () => {
  const base = (extra: AutomationGraph["connections"], nodes: AutomationGraph["nodes"] = []): AutomationGraph => ({
    nodes: [t, { id: "l", name: "Loop", type: "loop" }, { id: "c", name: "Each", type: "test_collect" }, ...nodes],
    connections: [{ source: "t", target: "l" }, { source: "l", target: "c", output: "loop" }, ...extra],
  })

  it("rejects a body path that cannot get back to the loop", () => {
    expect(validateGraph(base([]), { mode: "simple" }).join()).toMatch(/cannot lead back to the loop/)
  })

  it("rejects two nodes returning to the same loop", () => {
    const graph = base(
      [{ source: "c", target: "l" }, { source: "c", target: "e" }, { source: "e", target: "l" }],
      [{ id: "e", name: "Extra", type: "test_collect" }]
    )
    expect(validateGraph(graph, { mode: "simple" }).join()).toMatch(/only one node can connect back/)
  })

  it("accepts a body that returns through one node", () => {
    expect(validateGraph(base([{ source: "c", target: "l" }]), { mode: "simple" })).toEqual([])
  })
})

describe("merge", () => {
  const branches = (mode: string, extra: Record<string, unknown> = {}): AutomationGraph => ({
    nodes: [
      t,
      { id: "a", name: "A", type: "set", parameters: { values: { list: "={{ $json.a }}" } } },
      { id: "b", name: "B", type: "set", parameters: { values: { list: "={{ $json.b }}" } } },
      { id: "m", name: "Merge", type: "merge", parameters: { mode, ...extra } },
      { id: "z", name: "After", type: "test_collect" },
    ],
    connections: [
      { source: "t", target: "a" },
      { source: "t", target: "b" },
      { source: "a", target: "m" },
      { source: "b", target: "m" },
      { source: "m", target: "z" },
    ],
  })

  it("waits for both branches and runs once", async () => {
    const result = await run(branches("merge_objects"), { a: 1, b: 2 })
    expect(result.status).toBe("success")
    expect(result.node_runs.filter((n) => n.node_name === "Merge")).toHaveLength(1)
    expect(result.node_runs.filter((n) => n.node_name === "After")).toHaveLength(1)
    expect(seen).toEqual([{ list: 2 }])
  })

  it("appends lists in the order of the connections", async () => {
    const graph: AutomationGraph = {
      nodes: [t, { id: "a", name: "A", type: "set", parameters: { values: { x: 1 } } }, { id: "b", name: "B", type: "set", parameters: { values: { x: 2 } } }, { id: "m", name: "Merge", type: "merge", parameters: { mode: "append" } }],
      connections: [{ source: "t", target: "a" }, { source: "t", target: "b" }, { source: "b", target: "m" }, { source: "a", target: "m" }],
    }
    const result = await run(graph, {})
    expect(result.node_runs.find((n) => n.node_name === "Merge")!.output).toEqual([{ x: 2 }, { x: 1 }])
  })

  it("joins lists on a field", async () => {
    const graph: AutomationGraph = {
      nodes: [
        t,
        { id: "a", name: "Orders", type: "set", parameters: { values: { orders: "={{ $json.orders }}" } } },
        { id: "ax", name: "Orders list", type: "split_out", parameters: { field: "orders" } },
        { id: "b", name: "Customers", type: "set", parameters: { values: { customers: "={{ $json.customers }}" } } },
        { id: "bx", name: "Customers list", type: "split_out", parameters: { field: "customers" } },
        { id: "m", name: "Merge", type: "merge", parameters: { mode: "by_field", field: "customer_id", join: "left" } },
      ],
      connections: [
        { source: "t", target: "a" }, { source: "a", target: "ax" }, { source: "ax", target: "m" },
        { source: "t", target: "b" }, { source: "b", target: "bx" }, { source: "bx", target: "m" },
      ],
    }
    const data = { orders: [{ id: 1, customer_id: "c1" }, { id: 2, customer_id: "c9" }], customers: [{ customer_id: "c1", name: "Ann" }] }
    const out = (await run(graph, data)).node_runs.find((n) => n.node_name === "Merge")!.output
    expect(out).toEqual([{ id: 1, customer_id: "c1", name: "Ann" }, { id: 2, customer_id: "c9" }])
    const inner = (await run({ ...graph, nodes: graph.nodes.map((n) => (n.id === "m" ? { ...n, parameters: { mode: "by_field", field: "customer_id" } } : n)) }, data)).node_runs.find((n) => n.node_name === "Merge")!.output
    expect(inner).toEqual([{ id: 1, customer_id: "c1", name: "Ann" }])
  })

  it("is not held up by a branch that was not taken", async () => {
    const graph: AutomationGraph = {
      nodes: [
        t,
        { id: "if", name: "If", type: "if", parameters: { condition: "={{ $json.go }}" } },
        { id: "a", name: "A", type: "set", parameters: { values: { from: "a" } } },
        { id: "b", name: "B", type: "set", parameters: { values: { from: "b" } } },
        { id: "m", name: "Merge", type: "merge", parameters: { mode: "append" } },
        { id: "z", name: "After", type: "test_collect" },
      ],
      connections: [
        { source: "t", target: "if" },
        { source: "if", target: "a", output: "true" },
        { source: "if", target: "b", output: "false" },
        { source: "a", target: "m" },
        { source: "b", target: "m" },
        { source: "m", target: "z" },
      ],
    }
    const result = await run(graph, { go: true })
    expect(result.status).toBe("success")
    expect(seen).toEqual([{ from: "a" }].length ? [[{ from: "a" }]] : [])
  })

  it("pairs by position and merges objects", async () => {
    const result = await run(branches("by_position"), { a: [1, 2], b: [10, 20] })
    expect(result.status).toBe("success")
    const merged = result.node_runs.find((n) => n.node_name === "Merge")!.output
    expect(merged).toEqual([{ list: [10, 20] }])
  })
})

describe("on_error", () => {
  const boom = (extra: Record<string, unknown> = {}) => ({ id: "b", name: "Boom", type: "test_boom_on", parameters: { on: "x" }, ...extra }) as any
  const graph = (node: any, wires: AutomationGraph["connections"]): AutomationGraph => ({
    nodes: [t, node, { id: "n", name: "Next", type: "test_collect" }, { id: "r", name: "Recover", type: "test_collect" }],
    connections: [{ source: "t", target: "b" }, ...wires],
  })

  it("fails the run by default", async () => {
    expect((await run(graph(boom(), [{ source: "b", target: "n" }]), "x")).status).toBe("failed")
  })

  it("continues from the main output with the error as data", async () => {
    const result = await run(graph(boom({ on_error: "continue" }), [{ source: "b", target: "n" }]), "x")
    expect(result.status).toBe("success")
    expect(seen).toEqual([{ error: { message: "bad item", node: "Boom" } }])
    expect(result.node_runs[1]).toMatchObject({ status: "failed", error: "bad item", branch: "main" })
  })

  it("follows the error output, and the normal output when nothing fails", async () => {
    const wires = [{ source: "b", target: "n" }, { source: "b", target: "r", output: "error" }]
    const failing = graph(boom({ on_error: "branch" }), wires)
    expect(validateGraph(failing, { mode: "simple" })).toEqual([])
    await run(failing, "x")
    expect(seen).toEqual([{ error: { message: "bad item", node: "Boom" } }])
    seen.length = 0
    await run(failing, "ok")
    expect(seen).toEqual(["ok"])
  })

  it("only has an error output when asked for, and not on a loop or trigger", () => {
    const wire = [{ source: "b", target: "r", output: "error" }]
    const branching = (extra: Record<string, unknown> = {}) => ({ id: "b", name: "Check", type: "if", parameters: { condition: "true" }, ...extra }) as any
    expect(validateGraph(graph(branching(), wire), { mode: "simple" }).join()).toMatch(/no output "error"/)
    expect(validateGraph(graph(branching({ on_error: "branch" }), wire), { mode: "simple" })).toEqual([])
    const loop = { id: "b", name: "Loop", type: "loop", on_error: "continue" } as any
    expect(validateGraph(graph(loop, []), { mode: "simple" }).join()).toMatch(/cannot carry on after an error/)
    expect(validateGraph(graph(boom({ on_error: "sometimes" }), []), { mode: "simple" }).join()).toMatch(/on_error must be/)
  })
})
