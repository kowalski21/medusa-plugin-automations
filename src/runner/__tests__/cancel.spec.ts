import "../../nodes"
import { registerNode } from "../../nodes"
import { AutomationGraph } from "../../types"
import { executeGraph } from ".."

const started: string[] = []
registerNode({
  type: "test_hang",
  label: "Hang",
  // waits until it is told to stop, like a slow request would
  execute: ({ signal, parameters }) =>
    new Promise((_, reject) => {
      started.push(parameters.name)
      signal?.addEventListener("abort", () => reject(new Error("aborted")))
    }),
})
registerNode({ type: "test_mark", label: "Mark", execute: ({ parameters }) => { started.push(parameters.name); return { output: {} } } })

const t = { id: "t", name: "Trigger", type: "trigger" }
const graph: AutomationGraph = {
  nodes: [t, { id: "a", name: "Slow", type: "test_hang", parameters: { name: "slow" } }, { id: "b", name: "After", type: "test_mark", parameters: { name: "after" } }],
  connections: [{ source: "t", target: "a" }, { source: "a", target: "b" }],
}
const base = { graph, trigger: { type: "manual" as const, data: {} }, automation: { id: "x", name: "X" }, runId: "r", container: {} as any }

beforeEach(() => { started.length = 0 })

describe("canceling a simple run", () => {
  it("aborts the node that is running and starts no other", async () => {
    let asked = 0
    const result = await executeGraph({ ...base, isCanceled: async () => ++asked > 1 })
    expect(result.status).toBe("canceled")
    expect(started).toEqual(["slow"])
    expect(result.node_runs.map((n) => `${n.node_name}:${n.status}`)).toEqual(["Trigger:success", "Slow:canceled"])
  })

  it("runs to the end when nothing asks for a stop", async () => {
    const quick: AutomationGraph = { ...graph, nodes: graph.nodes.map((n) => (n.id === "a" ? { ...n, type: "test_mark" } : n)) }
    const result = await executeGraph({ ...base, graph: quick, isCanceled: async () => false })
    expect(result.status).toBe("success")
    expect(started).toEqual(["slow", "after"])
  })
})
