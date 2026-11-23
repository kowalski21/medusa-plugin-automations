import "../index"
import { MedusaWorkflow } from "@medusajs/framework/workflows-sdk"
import { getNode } from "../registry"

const base = { trigger: { type: "manual", data: null }, automation: { id: "a", name: "A" } }
const text = (value: string) => ({ type: "text", text: value })
const use = (id: string, name: string, input: unknown = {}) => ({ type: "tool_use", id, name, input })
const reply = (content: unknown[], stop_reason: string) => ({ content, stop_reason, usage: { input_tokens: 10, output_tokens: 5 } })

const schema = {
  type: "object", required: ["selector", "update"],
  properties: {
    selector: { type: "object", required: ["id"], properties: { id: { type: "string" } } },
    update: { type: "object", properties: { title: { type: "string" } } },
  },
}

describe("ai_agent proposals", () => {
  const run = async (script: any[], tools: Record<string, (args: any) => any>) => {
    let turn = 0
    const runAttachments = async (port: string, input: any, options?: any) => {
      if (port === "model") return [{ node_name: "M", output: script[Math.min(turn++, script.length - 1)] }]
      if (input.action === "describe") return Object.keys(tools).map((name) => ({ node_name: name, output: { description: "d", input_schema: { type: "object", properties: {} } } }))
      return [{ node_name: options.node_name, output: await tools[options.node_name](input.arguments) }]
    }
    return getNode("ai_agent")!.execute({ parameters: { prompt: "Go" }, input: null, container: {}, runAttachments, ...base } as any) as Promise<any>
  }
  const proposal = (summary: string) => ({ text: "Proposed", proposal: { summary, workflow_id: "update-products", input: { n: summary } } })

  it("collects what tools propose, numbered, and leaves out proposals that failed", async () => {
    const result = await run(
      [reply([use("a", "Fix"), use("b", "Fix"), use("c", "Bad")], "tool_use"), reply([text("Done")], "end_turn")],
      { Fix: (args: any) => proposal(`change ${++seq}`), Bad: () => ({ text: "no", is_error: true, proposal: { summary: "x", workflow_id: "w", input: {} } }) }
    )
    expect(result.output.proposed_actions).toEqual([
      { id: "action_1", tool: "Fix", summary: "change 1", workflow_id: "update-products", input: { n: "change 1" } },
      { id: "action_2", tool: "Fix", summary: "change 2", workflow_id: "update-products", input: { n: "change 2" } },
    ])
    expect(result.output.proposal_summary).toBe("1. change 1\n2. change 2")
    expect(result.output.tool_calls.map((call: any) => call.ok)).toEqual([true, true, false])
  })
  let seq = 0
  beforeEach(() => { seq = 0 })
  it("always reports an empty list, and refuses to collect more than ten", async () => {
    expect((await run([reply([text("Nothing to do")], "end_turn")], {})).output).toMatchObject({ proposed_actions: [], proposal_summary: "" })
    const eleven = Array.from({ length: 11 }, (_, i) => use(`p${i}`, "Fix"))
    const many = await run([reply(eleven.slice(0, 10), "tool_use"), reply([eleven[10]], "tool_use"), reply([text("ok")], "end_turn")], { Fix: () => proposal("x") })
    expect(many.output.proposed_actions).toHaveLength(10)
    expect(many.output.tool_calls.at(-1)).toEqual({ tool: "Fix", ok: false })
  })
})

describe("agent_workflow_tool", () => {
  const tool = getNode("agent_workflow_tool")!
  const call = (input: unknown, parameters: Record<string, unknown> = { workflow_id: "update-products", input_schema: schema, description: "Retitles a product" }) =>
    tool.execute({ parameters, input, container: {}, ...base } as any) as Promise<any>

  it("says it only proposes, and gives the model the schema", async () => {
    const { output } = await call({ action: "describe" })
    expect(output.description).toBe("Retitles a product This does not run now: it proposes the action, and a person approves or rejects it later.")
    expect(output.input_schema).toEqual(schema)
  })
  it("records a valid proposal without running anything", async () => {
    const args = { selector: { id: "prod_1" }, update: { title: "New" } }
    const { output } = await call({ action: "call", arguments: args })
    expect(output.text).toContain("Proposed, not run")
    expect(output.proposal).toEqual({ summary: `Retitles a product: ${JSON.stringify(args)}`, workflow_id: "update-products", input: args })
  })
  it("refuses what does not fit the schema, including values that look like expressions", async () => {
    for (const [args, message] of [
      [{ update: { title: "x" } }, "input.selector: is required"],
      [{ selector: { id: 5 }, update: {} }, "input.selector.id: expected string"],
      [{ selector: { id: "p" }, update: {}, force: true }, "input.force: is not a known field"],
      [{ selector: { id: "=$json.secret" }, update: {} }, "no value may start with ="],
      [{ selector: { id: "p" }, update: { title: ["=x"] } }, "no value may start with ="],
    ] as [unknown, string][]) {
      const { output } = await call({ action: "call", arguments: args })
      expect(output).toMatchObject({ is_error: true, text: expect.stringContaining(message) })
      expect(output.proposal).toBeUndefined()
    }
  })
  it("refuses workflows that have their own node, and settings that are not usable", async () => {
    await expect(call({ action: "describe" }, { workflow_id: "automation-price-sync", input_schema: schema })).rejects.toThrow("Price Sync node")
    await expect(call({ action: "describe" }, { workflow_id: "w" })).rejects.toThrow("input schema")
    await expect(call({ rows: [] })).rejects.toThrow("called by an AI Agent")
    expect(tool.check!({})).toEqual(["parameters.workflow_id is required"])
    expect(tool.check!({ workflow_id: "automation-price-sync", input_schema: { type: "string" } })).toHaveLength(2)
    expect(tool.check!({ workflow_id: "update-products", input_schema: schema })).toEqual([])
  })
})

describe("agent_apply_actions", () => {
  const node = getNode("agent_apply_actions")!
  const approved = { approval: { approved: true, decision: "approved" } }
  const action = (n: number, workflow_id = "update-products") => ({ id: `action_${n}`, tool: "Fix", summary: `s${n}`, workflow_id, input: { n } })
  const exec = (input: unknown, parameters: Record<string, unknown> = { allowed_workflows: ["update-products"] }, extra: Record<string, unknown> = {}) =>
    node.execute({ parameters, input, container: {}, ...base, ...extra } as any) as Promise<any>

  const durable = { run_id: "run1", node_id: "apply", attempt: 2 }
  const workflows = (fail: (input: any) => boolean = () => false) => {
    const runs: any[] = []
    const cancels: any[] = []
    jest.spyOn(MedusaWorkflow, "getWorkflow").mockImplementation((() => () => ({
      run: async ({ input, context }: any) => {
        runs.push({ input, transactionId: context.transactionId })
        if (fail(input)) throw new Error(`workflow failed for ${input.n}`)
        return { result: { done: input.n }, transaction: { id: context.transactionId } }
      },
      cancel: async ({ transactionId }: any) => { cancels.push(transactionId) },
    })) as any)
    return { runs, cancels }
  }
  afterEach(() => jest.restoreAllMocks())

  it("runs nothing unless a person approved", async () => {
    const { runs } = workflows()
    const proposed = { proposed_actions: [action(1)] }
    for (const input of [proposed, { ...proposed, approval: { approved: false, decision: "rejected" } }, { ...proposed, approval: { approved: "true" } }, null]) {
      await expect(exec(input, undefined, { durable })).rejects.toThrow("nothing was approved")
    }
    expect(runs).toEqual([])
  })
  it("refuses a workflow that is not on its list before running any action", async () => {
    const { runs } = workflows()
    await expect(exec({ ...approved, proposed_actions: [action(1), action(2, "delete-products")] }, undefined, { durable })).rejects.toThrow('"delete-products", which this node may not run')
    await expect(exec({ ...approved, proposed_actions: [{ id: "x" }] }, undefined, { durable })).rejects.toThrow("malformed")
    await expect(exec({ ...approved, proposed_actions: [] }, { allowed_workflows: [] }, { durable })).rejects.toThrow("list the workflows")
    expect(runs).toEqual([])
  })
  it("runs each approved action in its own transaction and reports the results", async () => {
    const { runs } = workflows()
    const result = await exec({ ...approved, proposed_actions: [action(1), action(2)] }, undefined, { durable })
    expect(result.branch).toBe("applied")
    expect(runs.map((run) => run.transactionId)).toEqual(["run1:apply:action_1:2", "run1:apply:action_2:2"])
    expect(runs.map((run) => run.input)).toEqual([{ n: 1 }, { n: 2 }])
    expect(result.output).toMatchObject({ status: "applied", count: 2, applied: [{ id: "action_1", result: { done: 1 } }, { id: "action_2", result: { done: 2 } }], approval: approved.approval })
    expect(result.compensation).toHaveLength(2)
  })
  it("stops at the first failure without raising it, so a retry cannot repeat the actions already done", async () => {
    const { runs } = workflows((input) => input.n === 2)
    const result = await exec({ ...approved, proposed_actions: [action(1), action(2), action(3)] }, undefined, { durable })
    expect(result.branch).toBe("failed")
    expect(result.output).toMatchObject({ status: "failed", count: 1, failed: { id: "action_2", error: "workflow failed for 2" }, skipped: ["action_3"] })
    expect(runs).toHaveLength(2)
    expect(result.compensation.map((entry: any) => entry.id)).toEqual(["action_1"])
  })
  it("with nothing proposed, applies nothing; and undoes what it did in reverse order", async () => {
    const { cancels } = workflows()
    expect((await exec({ ...approved }, undefined, { durable })).output).toMatchObject({ status: "applied", count: 0 })
    const result = await exec({ ...approved, proposed_actions: [action(1), action(2)] }, undefined, { durable })
    await node.compensate!({ parameters: { allowed_workflows: ["update-products"] }, input: null, container: {}, compensation: result.compensation, output: result.output, ...base } as any)
    expect(cancels).toEqual(["run1:apply:action_2:2", "run1:apply:action_1:2"])
  })
  it("only works in durable mode and checks its list", () => {
    expect(node.durableOnly).toBe(true)
    expect(node.check!({ allowed_workflows: [] })).toHaveLength(1)
    expect(node.check!({ allowed_workflows: ["update-products"] })).toEqual([])
  })
})
