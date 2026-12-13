import "../../nodes"
import { checkDependencies, childGraph } from "../child-automation"
import { executeGraph } from "../execute-graph"
import { runSingleNode } from "../run-single-node"
import { validateGraph } from "../validate-graph"
import type { AutomationGraph } from "../../types"

const shape = { type: "object", properties: { count: { type: "integer" } }, required: ["count"] }
const start = { id: "s", name: "Start", type: "trigger" }
const result = {
  id: "r",
  name: "Answer",
  type: "return_data",
  parameters: { value: { count: "={{ $json.count }}" } },
}
const contract = { input: shape, output: shape, reusable: true }
const graph: AutomationGraph = {
  nodes: [
    { ...start, parameters: { contract } },
    result,
    { id: "side", type: "set", name: "Side", parameters: { values: { side: true } } },
  ],
  connections: [
    { source: "s", target: "r" },
    { source: "s", target: "side" },
  ],
}
const call = (id: string): AutomationGraph => ({
  nodes: [start, { id: "call", name: "Child", type: "run_automation", parameters: { automation_id: id } }],
  connections: [{ source: "s", target: "call" }],
})
const automation = { id: "parent", name: "Parent" }
const run = (g: AutomationGraph, data: unknown) =>
  executeGraph({
    graph: g,
    automation,
    trigger: { type: "manual", data },
    runId: "test",
    container: {} as any,
  })
const stored = (g: AutomationGraph) =>
  ({
    retrieveAutomation: jest.fn(async () => ({ id: "child", name: "Child", graph: g, version: 2 })),
    listAutomationVersions: jest.fn(async () => [{ graph }]),
  }) as any

it("returns explicit output even if a later sibling finishes last", async () => {
  expect(validateGraph(graph)).toEqual([])
  const r = await run(graph, { count: 2 })
  expect(r.status).toBe("success")
  expect(r.node_runs.at(-1)?.output).toEqual({ side: true })
  expect(r.output).toEqual({ count: 2 })
})
it("checks the return schema after resolving expressions", async () => {
  const r = await run(graph, { count: "bad" })
  expect(r.status).toBe("failed")
  expect(r.error).toContain("output.count")
})
it("rejects ambiguous and missing results", async () => {
  const extra = { ...result, id: "another", name: "Another" }
  const two = await run(
    {
      nodes: [...graph.nodes, extra],
      connections: [...graph.connections, { source: "s", target: "another" }],
    },
    { count: 4 },
  )
  expect(two.error).toContain("Multiple Return")
  const none = await run({ ...graph, connections: [{ source: "s", target: "side" }] }, {})
  expect(none.error).toContain("No Return")
})
it("rejects output contracts without a return and invalid schemas", () => {
  const g = structuredClone(graph)
  g.nodes.splice(1, 1)
  expect(validateGraph(g).join()).toContain("Return Data")
  g.nodes[0].parameters = { contract: { input: { type: "broken" } } }
  expect(validateGraph(g).join()).toContain("input")
})
it("detects indirect recursion before save", async () => {
  await expect(checkDependencies(stored(call("parent")), call("child"), "parent")).rejects.toThrow("Circular")
})
it("uses pinned schemas and current access rules", async () => {
  const current = call("other")
  current.nodes[0].parameters = { contract: { allowed_parents: ["parent"] } }
  const service = stored(current)
  expect((await childGraph(service, "child", 1, "parent")).graph).toEqual(graph)
  await expect(childGraph(service, "child", 1, "other")).rejects.toThrow("not permitted")
  await expect(childGraph(service, "child", 3, "parent")).rejects.toThrow("Invalid child version")
  current.nodes[0].parameters = { contract: { reusable: false } }
  await expect(childGraph(service, "child", 1, "parent")).rejects.toThrow("private")
})
it("validates child inputs without dispatching or reserving a run", async () => {
  const parent = call("child")
  const service = stored(graph)
  const trial = (count: unknown) =>
    runSingleNode({
      automation,
      graph: parent,
      node: parent.nodes[1],
      container: { resolve: () => service } as any,
      validateOnly: true,
      input: { count },
    })
  expect((await trial(2)).node_run.output).toMatchObject({ input: { count: 2 }, version: 2 })
  expect((await trial("x")).node_run.error).toContain("input.count")
})
it("preflights every item in a static batch", async () => {
  const parent = call("child")
  parent.nodes[1].parameters = {
    automation_id: "child",
    for_each: true,
    items: [{ count: 2 }, { count: 1.5 }],
  }
  await expect(checkDependencies(stored(graph), parent, "parent")).rejects.toThrow("input.count")
})
