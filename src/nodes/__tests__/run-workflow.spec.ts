import * as catalog from "../../discovery/catalog"
import { registerWorkflowPreset } from "../../discovery/workflow-presets"
import { runSingleNode } from "../../runner/run-single-node"
import { validateGraph } from "../../runner/validate-graph"
import { executeSelectedWorkflow } from "../builtin/run-workflow"
import { guardedWorkflow } from "../../durable/workflow-claim"

jest.mock("../../discovery/catalog", () => ({
  ...jest.requireActual("../../discovery/catalog"),
  getWorkflowDetail: jest.fn(),
}))
const id = "test-workflow-node"
const p = { workflow_id: id, input: { count: 2 } }
const automation = { id: "a", name: "Demo" }
const node = { id: "node", type: "run_workflow", name: "Workflow", parameters: p }
const graph = {
  nodes: [{ id: "trigger", name: "Start", type: "trigger" }, node],
  connections: [{ source: "trigger", target: "node" }],
}
const run = jest.fn(async ({ input }: any) => ({ result: input }))
const container: any = { resolve: () => ({ run: (_: string, args: any) => run(args) }) }
const execute = (parameters: any) => executeSelectedWorkflow({ parameters, automation, container } as any)

beforeEach(() => {
  run.mockClear()
  registerWorkflowPreset(id, {
    allowedAutomations: undefined,
    allowedTrialActors: undefined,
    requireApproval: false,
  })
  jest.mocked(catalog.getWorkflowDetail).mockImplementation((key) =>
    key === id
      ? ({
          id,
          input: {
            type: "object",
            required: ["count"],
            properties: { count: { type: "integer", minimum: 1 } },
          },
          definitions: {},
        } as any)
      : undefined,
  )
})
afterEach(() => jest.restoreAllMocks())

it("reports unknown workflows and invalid settings at save time", () => {
  const check = (parameters: any) =>
    validateGraph({ ...graph, nodes: [graph.nodes[0], { ...node, parameters }] })
  expect(check({ workflow_id: "missing" }).join()).toContain("not registered")
  expect(check({ workflow_id: id, input: {} }).join()).toContain("parameters.input.count")
  expect(check({ ...p, input: { count: "={{ $json.count }}" } })).toEqual([])
})
it("validates every resolved item before the first side effect", async () => {
  await expect(execute({ ...p, each: true, input: [{ count: 1 }, { count: "=2" }] })).rejects.toThrow(
    "input[1].count",
  )
  await expect(execute({ ...p, input: { count: 1.5 } })).rejects.toThrow("integer")
  expect(run).not.toHaveBeenCalled()
})
it("projects named fields for each execution", async () => {
  const result = await execute({
    ...p,
    each: true,
    input: [{ count: 1 }, { count: 2 }],
    output_fields: { amount: "count" },
  })
  expect(result.output).toEqual([{ amount: 1 }, { amount: 2 }])
})
it("resolves array mapping in a preview without executing", async () => {
  const preview = await runSingleNode({
    automation,
    graph,
    container,
    validateOnly: true,
    input: { items: [{ n: 3 }] },
    node: {
      ...node,
      parameters: {
        workflow_id: id,
        each: true,
        input: '={{ $json.items.map(item => ({ "count": item["n"] })) }}',
      },
    },
  })
  expect(preview.node_run.output).toMatchObject({ input: [{ count: 3 }], schema: "validated" })
  expect(run).not.toHaveBeenCalled()
})
it("enforces server policies even if a graph omits its approval setting", async () => {
  registerWorkflowPreset(id, { requireApproval: true })
  expect(validateGraph(graph, { mode: "durable" }).join()).toContain("approved output")
  await expect(execute(p)).rejects.toThrow("approved branch")
  registerWorkflowPreset(id, { requireApproval: false, allowedAutomations: ["other"] })
  await expect(execute(p)).rejects.toThrow("not permitted")
  expect(run).not.toHaveBeenCalled()
})
it("denies unauthorized live trials", async () => {
  registerWorkflowPreset(id, { allowedTrialActors: ["user"] })
  const result = await runSingleNode({ automation, graph, container, node, actorId: "another" })
  expect(result.node_run.error).toContain("live trials")
  expect(run).not.toHaveBeenCalled()
})

function storage() {
  const rows = new Map<string, string>()
  const db = {
    execute: async (sql: string, [a, b, c]: string[]) => {
      if (sql.startsWith("select")) return rows.has(a) ? [{ payload: rows.get(a) }] : []
      if (sql.startsWith("insert")) rows.set(a, c ?? "pending")
      if (sql.startsWith("update")) rows.set(b, a)
      if (sql.startsWith("delete")) rows.delete(a)
    },
  }
  const service = { withAutomationLock: (_: string, cb: Function) => cb(null, { transactionManager: db }) }
  return {
    automation,
    durable: { run_id: "run", node_id: "wf", attempt: 1 },
    container: {
      resolve: (key: string) =>
        key === "configModule" ? { projectConfig: { http: { jwtSecret: "test-secret" } } } : service,
    } as any,
  }
}
it("reuses completed checkpoints and refuses cross-run duplicate keys", async () => {
  const args = storage()
  const work = jest.fn(async () => ({ output: "ok", compensation: { transaction_id: "abc" } }))
  await guardedWorkflow(args, work, false, "order-1")
  args.durable.attempt++
  expect(await guardedWorkflow(args, work, false, "order-1")).toMatchObject({
    output: "ok",
    compensation: { transaction_id: "abc" },
  })
  args.durable.run_id = "next"
  await expect(guardedWorkflow(args, work, false, "order-1")).rejects.toThrow("already used")
  expect(work).toHaveBeenCalledTimes(1)
})
it("blocks uncertain outcomes unless the server explicitly permits retry", async () => {
  for (const safe of [false, true]) {
    const args = storage()
    const work = jest.fn(async () => {
      throw new Error("lost connection")
    })
    await expect(guardedWorkflow(args, work, safe)).rejects.toThrow("lost connection")
    await expect(guardedWorkflow(args, work, safe)).rejects.toThrow(
      safe ? "lost connection" : "already dispatched",
    )
    expect(work).toHaveBeenCalledTimes(safe ? 2 : 1)
  }
})
