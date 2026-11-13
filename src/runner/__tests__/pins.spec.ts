import "../../nodes"
import { registerNode } from "../../nodes"
import { AutomationGraph } from "../../types"
import { executeGraph } from ".."
import { runSingleNode } from "../run-single-node"

const calls: Record<string, number> = {}
registerNode({
  type: "test_pin_count",
  label: "Count",
  execute: ({ parameters, input }) => {
    calls[parameters.key] = (calls[parameters.key] ?? 0) + 1
    return { output: { key: parameters.key, saw: input, label: parameters.label } }
  },
})

const graph: AutomationGraph = {
  nodes: [
    { id: "t", name: "Trigger", type: "trigger" },
    { id: "a", name: "Fetch", type: "test_pin_count", parameters: { key: "a" }, pinned: { output: { price: 5 } } },
    { id: "b", name: "Use", type: "test_pin_count", parameters: { key: "b", label: "={{ $('Fetch').json.price }}" } },
  ],
  connections: [
    { source: "t", target: "a" },
    { source: "a", target: "b" },
  ],
}
const automation = { id: "x", name: "X" }

beforeEach(() => {
  for (const key of Object.keys(calls)) delete calls[key]
})

describe("pinned data", () => {
  it("skips a pinned node in a manual run and passes its sample on", async () => {
    const result = await executeGraph({ graph, trigger: { type: "manual", data: {} }, automation, runId: "r", container: {} as any })
    expect(result.status).toBe("success")
    expect(calls.a).toBeUndefined()
    expect(result.node_runs[1]).toMatchObject({ pinned: true, output: { price: 5 } })
    expect(result.node_runs[2].output).toEqual({ key: "b", saw: { price: 5 }, label: 5 })
  })

  it("ignores pins in runs that are not manual", async () => {
    const result = await executeGraph({ graph, trigger: { type: "event", data: {} }, automation, runId: "r", container: {} as any })
    expect(calls.a).toBe(1)
    expect(result.node_runs[1].pinned).toBeUndefined()
  })
})

describe("running a single node", () => {
  it("takes its input from the pinned node before it", async () => {
    const out = await runSingleNode({ graph, node: graph.nodes[2], automation, container: {} as any })
    expect(out.input_source).toBe("pinned")
    expect(out.node_run).toMatchObject({ status: "success", output: { saw: { price: 5 }, label: 5 } })
    expect(calls.a).toBeUndefined()
  })

  it("falls back to the input the node had in the last run", async () => {
    const plain: AutomationGraph = { ...graph, nodes: graph.nodes.map(({ pinned, ...n }) => n) }
    const out = await runSingleNode({
      graph: plain,
      node: plain.nodes[2],
      automation,
      container: {} as any,
      lastRun: {
        id: "run_1",
        trigger: { type: "manual", data: {} },
        node_runs: [
          { node_id: "a", node_name: "Fetch", node_type: "x", status: "success", input: {}, output: { price: 9 }, started_at: "", finished_at: "" },
          { node_id: "b", node_name: "Use", node_type: "x", status: "failed", input: { price: 9 }, error: "x", started_at: "", finished_at: "" },
        ],
      },
    })
    expect(out.input_source).toBe("last_run")
    expect(out.from_run_id).toBe("run_1")
    expect(out.node_run.output).toMatchObject({ saw: { price: 9 }, label: 9 })
  })

  it("uses a given input over everything, and reports a failure instead of throwing", async () => {
    const out = await runSingleNode({ graph, node: graph.nodes[2], automation, container: {} as any, input: { price: 1 } })
    expect(out.input_source).toBe("given")
    expect(out.node_run.output).toMatchObject({ saw: { price: 1 } })

    registerNode({ type: "test_pin_boom", label: "Boom", execute: () => { throw new Error("nope") } })
    const failed = await runSingleNode({ graph, node: { id: "z", name: "Z", type: "test_pin_boom" }, automation, container: {} as any })
    expect(failed.node_run).toMatchObject({ status: "failed", error: "nope" })
  })

  it("refuses a node that pauses the run", async () => {
    await expect(
      runSingleNode({ graph, node: { id: "w", name: "W", type: "wait" }, automation, container: {} as any })
    ).rejects.toThrow(/durable/)
  })
})
