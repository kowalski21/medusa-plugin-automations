import { medusaIntegrationTestRunner } from "@medusajs/test-utils"
import { createStep, createWorkflow, StepResponse, WorkflowResponse } from "@medusajs/framework/workflows-sdk"
import { adminHeaders, createAdminUser } from "../helpers/create-admin-user"

jest.setTimeout(240_000)
process.env.AUTOMATIONS_ENCRYPTION_KEY = "e".repeat(64)

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
async function waitFor<T>(check: () => Promise<T | undefined>, ms = 30_000): Promise<T> {
  const deadline = Date.now() + ms
  for (;;) {
    const value = await check()
    if (value !== undefined) return value
    if (Date.now() > deadline) throw new Error("Timed out waiting for the condition")
    await sleep(200)
  }
}

// A workflow with an effect that can be seen and undone: it writes a note, and its compensation puts the old one back.
const notes = new Map<string, string>()
const setNote = createStep(
  "agent-test-set-note-step",
  async (input: { key: string; value: string }) => {
    const previous = notes.get(input.key) ?? null
    notes.set(input.key, input.value)
    return new StepResponse(input, { key: input.key, previous })
  },
  async (undo?: { key: string; previous: string | null }) => {
    if (!undo) return
    if (undo.previous === null) notes.delete(undo.key)
    else notes.set(undo.key, undo.previous)
  }
)
createWorkflow("agent-test-set-note", (input: { key: string; value: string }) => new WorkflowResponse(setNote(input)))

const SCHEMA = {
  type: "object", required: ["key", "value"],
  properties: { key: { type: "string" }, value: { type: "string" } },
}

medusaIntegrationTestRunner({
  env: { REDIS_URL: process.env.REDIS_URL },
  testSuite: ({ api, getContainer }) => {
    const realFetch = global.fetch
    let modelRequests: any[] = []
    beforeEach(async () => {
      await createAdminUser(getContainer())
      notes.clear()
      modelRequests = []
      // The agent's model: first a proposal that does not fit the schema, then a valid one, then the answer.
      global.fetch = (async (input: any, init: any) => {
        const url = String(input?.url ?? input)
        if (!url.startsWith("https://api.anthropic.com/")) return realFetch(input, init)
        const body = JSON.parse(init.body)
        modelRequests.push({ headers: Object.fromEntries(new Headers(init.headers).entries()), body })
        const last = body.messages[body.messages.length - 1].content
        const reply = typeof last === "string"
          ? { content: [{ type: "tool_use", id: "t1", name: "Set_note", input: { key: "greeting", value: "hello", extra: true } }], stop_reason: "tool_use" }
          : last[0].is_error
            ? { content: [{ type: "tool_use", id: "t2", name: "Set_note", input: { key: "greeting", value: "hello" } }], stop_reason: "tool_use" }
            : { content: [{ type: "text", text: "Proposed a note." }], stop_reason: "end_turn" }
        return new Response(JSON.stringify({ ...reply, usage: { input_tokens: 10, output_tokens: 5 } }), { status: 200, headers: { "content-type": "application/json" } })
      }) as typeof fetch
      await api.post("/admin/automation-credentials", { name: "Claude", type: "header", values: { name: "x-api-key", value: "sk-integration-1" }, allowed_hosts: ["api.anthropic.com"] }, adminHeaders)
    })
    afterEach(() => { global.fetch = realFetch })

    const graph = (options: { allowed?: string[]; failAfter?: boolean } = {}) => ({
      nodes: [
        { id: "t", name: "Trigger", type: "trigger" },
        { id: "agent", name: "Agent", type: "ai_agent", parameters: { prompt: "Say hello in a note." } },
        { id: "model", name: "Claude", type: "anthropic_model", parameters: { credential: "Claude" } },
        { id: "tool", name: "Set note", type: "agent_workflow_tool", parameters: { description: "Sets a note.", workflow_id: "agent-test-set-note", input_schema: SCHEMA } },
        { id: "approval", name: "Review", type: "approval", parameters: { title: "Review the agent", message: "={{ $json.proposal_summary }}", timeout: 60 } },
        { id: "apply", name: "Apply", type: "agent_apply_actions", parameters: { allowed_workflows: options.allowed ?? ["agent-test-set-note"] } },
        { id: "declined", name: "Declined", type: "set", parameters: { values: { declined: true } } },
        ...(options.failAfter ? [{ id: "boom", name: "Boom", type: "http_request", parameters: { url: "http://169.254.169.254/latest" } }] : []),
      ],
      connections: [
        { source: "t", target: "agent" },
        { source: "agent", target: "approval", output: "completed" },
        { source: "approval", target: "apply", output: "approved" },
        { source: "approval", target: "declined", output: "rejected" },
        ...(options.failAfter ? [{ source: "apply", target: "boom", output: "applied" }] : []),
      ],
      attachments: [{ source: "model", target: "agent", port: "model" }, { source: "tool", target: "agent", port: "tools" }],
    })
    const start = async (options?: Parameters<typeof graph>[0]) => {
      const automation = (await api.post("/admin/automations", { name: "Agent approval", execution_mode: "durable", is_active: true, graph: graph(options) }, adminHeaders)).data.automation
      const run = (await api.post(`/admin/automations/${automation.id}/run`, { data: {} }, adminHeaders)).data.run
      return { id: automation.id as string, runId: run.id as string }
    }
    const getRun = async (id: string, runId: string) => (await api.get(`/admin/automations/${id}/runs/${runId}`, adminHeaders)).data.run
    const until = async (id: string, runId: string, done: (run: any) => boolean) => {
      let last: any
      try {
        return await waitFor(async () => { last = await getRun(id, runId); return done(last) ? last : undefined })
      } catch (error) {
        throw new Error(`${(error as Error).message}; model saw ${JSON.stringify(modelRequests.at(-1)?.body.messages.at(-1))}; the run was ${JSON.stringify({ status: last?.status, error: last?.error, nodes: last?.node_runs?.items?.map((n: any) => ({ id: n.node_id, status: n.status, error: n.error, branch: n.branch, output: n.node_id === "agent" ? n.output : undefined })) })}`)
      }
    }
    const settled = (run: any) => run.status !== "waiting" && run.status !== "running" && run.status !== "queued"
    const node = (run: any, nodeId: string) => run.node_runs.items.find((entry: any) => entry.node_id === nodeId)
    const decide = (id: string, runId: string, decision: "approved" | "rejected") => api.post(`/admin/automations/${id}/runs/${runId}/approval`, { decision }, adminHeaders)

    describe("agent proposals and approval", () => {
      it("proposes, changes nothing while it waits, and applies only after approval", async () => {
        const { id, runId } = await start()
        const waiting = await until(id, runId, (r) => r.status === "waiting")
        expect(node(waiting, "agent").output).toMatchObject({
          status: "completed", tool_calls: [{ tool: "Set_note", ok: false }, { tool: "Set_note", ok: true }],
          proposed_actions: [{ id: "action_1", tool: "Set_note", workflow_id: "agent-test-set-note", input: { key: "greeting", value: "hello" } }],
        })
        expect(node(waiting, "approval").pending.message).toContain('"value":"hello"')
        expect(modelRequests[0].headers["x-api-key"]).toBe("sk-integration-1")
        expect(notes.size).toBe(0)

        await decide(id, runId, "approved")
        const done = await until(id, runId, settled)
        expect(done.status).toBe("success")
        expect(node(done, "apply")).toMatchObject({ branch: "applied", output: { status: "applied", count: 1, applied: [{ id: "action_1", workflow_id: "agent-test-set-note" }] } })
        expect(notes.get("greeting")).toBe("hello")
        expect(JSON.stringify(done)).not.toContain("sk-integration-1")
      })

      it("changes nothing when the proposal is rejected", async () => {
        const { id, runId } = await start()
        await until(id, runId, (r) => r.status === "waiting")
        await decide(id, runId, "rejected")
        const done = await until(id, runId, settled)
        expect(node(done, "declined")).toMatchObject({ status: "success" })
        expect(node(done, "apply")).toBeUndefined()
        expect(notes.size).toBe(0)
      })

      it("undoes the change with the workflow's own compensation when a later node fails", async () => {
        notes.set("greeting", "before")
        const { id, runId } = await start({ failAfter: true })
        await until(id, runId, (r) => r.status === "waiting")
        await decide(id, runId, "approved")
        const done = await until(id, runId, settled)
        expect(done.status).toBe("failed")
        expect(node(done, "apply").branch).toBe("applied")
        await waitFor(async () => (notes.get("greeting") === "before" ? true : undefined))
      })

      it("refuses a workflow that is not on the Apply node's list, and runs nothing", async () => {
        const { id, runId } = await start({ allowed: ["some-other-workflow"] })
        await until(id, runId, (r) => r.status === "waiting")
        await decide(id, runId, "approved")
        const done = await until(id, runId, settled)
        expect(done.status).toBe("failed")
        expect(node(done, "apply").error).toContain('"agent-test-set-note", which this node may not run')
        expect(notes.size).toBe(0)
      })
    })
  },
})
