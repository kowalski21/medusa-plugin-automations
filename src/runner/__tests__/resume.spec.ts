import "../../nodes"
import { registerNode } from "../../nodes"
import { AutomationGraph } from "../../types"
import { executeGraph } from ".."

const calls: Record<string, number> = {}
let failFirst = true

registerNode({
  type: "test_count",
  label: "Count",
  execute: ({ parameters }) => {
    calls[parameters.key] = (calls[parameters.key] ?? 0) + 1
    return { output: { key: parameters.key, n: calls[parameters.key] } }
  },
})
registerNode({
  type: "test_unreliable",
  label: "Unreliable",
  execute: ({ input }) => {
    calls.unreliable = (calls.unreliable ?? 0) + 1
    if (failFirst) throw new Error("service down")
    return { output: { fromPrevious: input } }
  },
})

const graph: AutomationGraph = {
  nodes: [
    { id: "t", name: "Trigger", type: "trigger" },
    { id: "a", name: "A", type: "test_count", parameters: { key: "a" } },
    { id: "b", name: "B", type: "test_unreliable" },
    { id: "c", name: "C", type: "test_count", parameters: { key: "c" } },
  ],
  connections: [
    { source: "t", target: "a" },
    { source: "a", target: "b" },
    { source: "b", target: "c" },
  ],
}

const run = (resume?: any, g = graph) =>
  executeGraph({ graph: g, trigger: { type: "manual", data: { x: 1 } }, automation: { id: "x", name: "X" }, runId: "r", container: {} as any, resume })

beforeEach(() => {
  for (const key of Object.keys(calls)) delete calls[key]
  failFirst = true
})

describe("resuming a failed run", () => {
  it("does not run the nodes that succeeded again, and carries on from the failed one", async () => {
    const first = await run()
    expect(first.status).toBe("failed")
    expect(first.node_runs.map((n) => n.status)).toEqual(["success", "success", "failed"])

    failFirst = false
    const retry = await run(first.node_runs)

    expect(retry.status).toBe("success")
    expect(calls.a).toBe(1) // not run again
    expect(calls.unreliable).toBe(2) // the failed node ran again
    expect(calls.c).toBe(1)
    expect(retry.node_runs.map((n) => [n.node_id, n.status, n.reused ?? false])).toEqual([
      ["t", "success", true],
      ["a", "success", true],
      ["b", "success", false],
      ["c", "success", false],
    ])
  })

  it("feeds the failed node the output it had the first time", async () => {
    const first = await run()
    failFirst = false
    const retry = await run(first.node_runs)
    const b = retry.node_runs.find((n) => n.node_id === "b")!
    expect(b.output).toEqual({ fromPrevious: { key: "a", n: 1 } })
  })

  it("fails again, at the same node, when it still fails", async () => {
    const first = await run()
    const retry = await run(first.node_runs)
    expect(retry.status).toBe("failed")
    expect(retry.error).toMatch(/service down/)
    expect(retry.node_runs.filter((n) => n.status === "failed")).toHaveLength(1)
    expect(calls.a).toBe(1)
  })

  it("refuses a log that does not end at a failed node", async () => {
    const ok = (await run()).node_runs.slice(0, 2)
    const result = await run(ok)
    expect(result.status).toBe("failed")
    expect(result.error).toMatch(/stopped at a failed node/)
  })

  it("refuses a log that does not match the graph", async () => {
    const first = await run()
    const other: AutomationGraph = { ...graph, connections: [{ source: "t", target: "b" }, { source: "b", target: "c" }] }
    const result = await run(first.node_runs, other)
    expect(result.status).toBe("failed")
    expect(result.error).toMatch(/does not match/)
  })

  it("refuses to resume from a result that was truncated in the log", async () => {
    const first = await run()
    const cut = first.node_runs.map((n) => (n.node_id === "a" ? { ...n, output: "[truncated: 99999 characters]" } : n))
    const result = await run(cut)
    expect(result.status).toBe("failed")
    expect(result.error).toMatch(/too large/)
  })
})
