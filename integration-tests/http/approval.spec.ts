import { medusaIntegrationTestRunner } from "@medusajs/test-utils"
import { resumeDueWaits } from "../../src/durable"
import { adminHeaders, createAdminUser } from "../helpers/create-admin-user"

jest.setTimeout(240_000)

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
async function waitFor<T>(check: () => Promise<T | undefined>, ms = 20_000): Promise<T> {
  const deadline = Date.now() + ms
  for (;;) {
    const value = await check()
    if (value !== undefined) return value
    if (Date.now() > deadline) throw new Error("Timed out waiting for the condition")
    await sleep(200)
  }
}

const graph = {
  nodes: [
    { id: "t", name: "Trigger", type: "trigger" },
    { id: "a", name: "Approve refund", type: "approval", parameters: { title: "=Refund {{ $json.order }}", message: "Check it", timeout_hours: 1 } },
    { id: "yes", name: "Approved path", type: "set", parameters: { values: { path: "yes", by: "={{ $json.approval.decided_by }}" } } },
    { id: "no", name: "Rejected path", type: "set", parameters: { values: { path: "no", why: "={{ $json.approval.comment }}" } } },
    { id: "late", name: "Timed out path", type: "set", parameters: { values: { path: "late", decision: "={{ $json.approval.decision }}" } } },
  ],
  connections: [
    { source: "t", target: "a" },
    { source: "a", target: "yes", output: "approved" },
    { source: "a", target: "no", output: "rejected" },
    { source: "a", target: "late", output: "timed_out" },
  ],
}

medusaIntegrationTestRunner({
  env: { REDIS_URL: process.env.REDIS_URL },
  testSuite: ({ api, getContainer }) => {
    const create = async (body: Record<string, unknown> = {}) =>
      (await api.post("/admin/automations", { name: "Approval", execution_mode: "durable", is_active: true, graph, ...body }, adminHeaders)).data.automation
    const run = async (id: string, data: unknown) => (await api.post(`/admin/automations/${id}/run`, { data }, adminHeaders)).data.run
    const getRun = async (id: string, runId: string) =>
      (await api.get(`/admin/automations/${id}/runs/${runId}`, adminHeaders)).data.run
    const status = (id: string, runId: string, want: string) =>
      waitFor(async () => {
        const r = await getRun(id, runId)
        return r.status === want ? r : undefined
      })
    const decide = (id: string, runId: string, body: unknown) =>
      api.post(`/admin/automations/${id}/runs/${runId}/approval`, body, adminHeaders).catch((e) => e.response)
    const pending = async () => (await api.get("/admin/automation-approvals", adminHeaders)).data.approvals

    beforeEach(async () => {
      await createAdminUser(getContainer())
    })

    describe("human approval", () => {
      it("parks the run, lists what it asks, and continues through approved", async () => {
        const a = await create()
        const started = await run(a.id, { order: "#1042" })
        const waiting = await status(a.id, started.id, "waiting")
        expect(waiting.node_runs.items[1]).toMatchObject({ status: "waiting", pending: { kind: "approval", title: "Refund #1042", message: "Check it" } })

        // the automations list says what ran last and that a person is needed
        const row = (await api.get("/admin/automations?limit=100", adminHeaders)).data.automations.find((x: any) => x.id === a.id)
        expect(row).toMatchObject({ awaiting_approval: 1, waiting_runs: 1, last_run: { id: started.id, status: "waiting" } })
        expect(row.last_run.node_runs).toBeUndefined()

        const listed = (await pending()).filter((p: any) => p.run_id === started.id)
        expect(listed).toEqual([expect.objectContaining({ automation_id: a.id, automation_name: "Approval", node_name: "Approve refund", title: "Refund #1042", input: { order: "#1042" } })])

        const res = await decide(a.id, started.id, { decision: "approved", comment: "fine" })
        expect(res.status).toBe(200)
        const done = await status(a.id, started.id, "success")
        const items = done.node_runs.items
        expect(items.map((n: any) => n.node_name)).toEqual(["Trigger", "Approve refund", "Approved path"])
        expect(items[1]).toMatchObject({ status: "success", branch: "approved" })
        expect(items[1].pending).toBeUndefined()
        expect(items[1].output.approval).toMatchObject({ decision: "approved", approved: true, comment: "fine" })
        expect(items[2].output.path).toBe("yes")

        expect((await pending()).some((p: any) => p.run_id === started.id)).toBe(false)
        const again = await decide(a.id, started.id, { decision: "rejected" })
        expect(again.status).toBe(400)
        expect(again.data.message).toMatch(/not waiting for an approval/)
      })

      it("continues through rejected with the comment", async () => {
        const a = await create()
        const started = await run(a.id, { order: "#7" })
        await status(a.id, started.id, "waiting")
        expect((await decide(a.id, started.id, { decision: "rejected", comment: "too big" })).status).toBe(200)
        const done = await status(a.id, started.id, "success")
        expect(done.node_runs.items.map((n: any) => n.node_name)).toEqual(["Trigger", "Approve refund", "Rejected path"])
        expect(done.node_runs.items[2].output).toMatchObject({ path: "no", why: "too big" })
      })

      it("continues through timed_out when nobody decides in time", async () => {
        const a = await create()
        const started = await run(a.id, { order: "#8" })
        await status(a.id, started.id, "waiting")
        expect(await resumeDueWaits(getContainer())).toBe(0)
        expect(await resumeDueWaits(getContainer(), new Date(Date.now() + 2 * 3600_000))).toBe(1)
        const done = await status(a.id, started.id, "success")
        expect(done.node_runs.items.map((n: any) => n.node_name)).toEqual(["Trigger", "Approve refund", "Timed out path"])
        expect(done.node_runs.items[2].output).toMatchObject({ path: "late", decision: "timed_out" })
      })

      it("refuses a bad decision, an other automation's run, and simple mode", async () => {
        const a = await create()
        const started = await run(a.id, { order: "#9" })
        await status(a.id, started.id, "waiting")
        expect((await decide(a.id, started.id, { decision: "maybe" })).status).toBe(400)
        const other = await create({ name: "Other" })
        expect((await decide(other.id, started.id, { decision: "approved" })).status).toBe(404)
        const simple = await api.post("/admin/automations", { name: "Simple", execution_mode: "simple", graph }, adminHeaders).catch((e) => e.response)
        expect(simple.status).toBe(400)
        expect(JSON.stringify(simple.data)).toMatch(/needs execution_mode durable/)
        await decide(a.id, started.id, { decision: "approved" })
        await status(a.id, started.id, "success")
      })
    })
  },
})
