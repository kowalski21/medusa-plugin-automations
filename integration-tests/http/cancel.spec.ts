import { medusaIntegrationTestRunner } from "@medusajs/test-utils"
import { resumeDueWaits } from "../../src/durable"
import { registerNode } from "../../src/nodes"
import { AUTOMATION_MODULE } from "../../src/types"
import { adminHeaders, createAdminUser } from "../helpers/create-admin-user"

jest.setTimeout(240_000)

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

const reached: string[] = []
registerNode({
  type: "test_hold",
  label: "Hold",
  execute: ({ signal, parameters }) =>
    new Promise((resolve, reject) => {
      reached.push(parameters.name)
      signal?.addEventListener("abort", () => reject(new Error("aborted")))
      // a safety net so a broken cancel does not hang the suite
      setTimeout(() => resolve({ output: { held: true } }), 25_000)
    }),
})
registerNode({ type: "test_after", label: "After", execute: ({ parameters }) => { reached.push(parameters.name); return { output: {} } } })

const trigger = { id: "t", name: "Trigger", type: "trigger" }
const holdGraph = {
  nodes: [trigger, { id: "h", name: "Hold", type: "test_hold", parameters: { name: "hold" } }, { id: "z", name: "After", type: "test_after", parameters: { name: "after" } }],
  connections: [{ source: "t", target: "h" }, { source: "h", target: "z" }],
}
const waitGraph = {
  nodes: [trigger, { id: "w", name: "Pause", type: "wait", parameters: { seconds: 3600 } }, { id: "z", name: "After", type: "test_after", parameters: { name: "after" } }],
  connections: [{ source: "t", target: "w" }, { source: "w", target: "z" }],
}

medusaIntegrationTestRunner({
  env: { REDIS_URL: process.env.REDIS_URL },
  testSuite: ({ api, getContainer }) => {
    const service = () => getContainer().resolve(AUTOMATION_MODULE) as any
    const create = async (body: Record<string, unknown>) =>
      (await api.post("/admin/automations", { name: "Cancel", is_active: true, ...body }, adminHeaders)).data.automation
    const runsOf = async (id: string) => (await api.get(`/admin/automations/${id}/runs`, adminHeaders)).data.runs as any[]
    const cancel = (id: string, runId: string) =>
      api.post(`/admin/automations/${id}/runs/${runId}/cancel`, {}, adminHeaders).catch((e) => e.response)
    const status = (id: string, runId: string, want: string) =>
      waitFor(async () => (await runsOf(id)).find((r) => r.id === runId && r.status === want))

    beforeEach(async () => {
      reached.length = 0
      await createAdminUser(getContainer())
    })

    describe("canceling a run", () => {
      it("stops a simple run that is in the middle of a node, and runs nothing after it", async () => {
        const a = await create({ execution_mode: "simple", graph: holdGraph })
        const started = api.post(`/admin/automations/${a.id}/run`, { data: {} }, adminHeaders)
        const running = await waitFor(async () => reached.includes("hold") ? (await runsOf(a.id)).find((r) => r.status === "running") : undefined)

        const res = await cancel(a.id, running.id)
        expect(res.status).toBe(200)
        expect(res.data.run.status).toBe("canceled")

        // the request that started the run comes back once the executor has noticed
        expect((await started).data.run.status).toBe("canceled")
        const done = await status(a.id, running.id, "canceled")
        expect(done.error).toBe("Canceled")
        expect(done.finished_at).toBeTruthy()
        expect(done.node_runs.items.map((n: any) => `${n.node_name}:${n.status}`)).toEqual(["Trigger:success", "Hold:canceled"])
        expect(reached).toEqual(["hold"])

        const again = await cancel(a.id, running.id)
        expect(again.status).toBe(400)
        expect(again.data.message).toMatch(/already canceled/)
      })

      it("does not start the failure handler for a canceled run", async () => {
        const handler = await create({ name: "Handler", graph: { nodes: [trigger, { id: "m", name: "Mark", type: "test_after", parameters: { name: "handler" } }], connections: [{ source: "t", target: "m" }] } })
        const a = await create({ execution_mode: "simple", graph: holdGraph, error_automation_id: handler.id })
        const started = api.post(`/admin/automations/${a.id}/run`, { data: {} }, adminHeaders)
        const running = await waitFor(async () => (await runsOf(a.id)).find((r) => r.status === "running"))
        await cancel(a.id, running.id)
        await started
        await sleep(1500)
        expect(reached).not.toContain("handler")
        expect(await service().listAutomationRuns({ automation_id: handler.id })).toHaveLength(0)
      })

      it("stops a durable run that waits, keeps what it did, and it is never resumed", async () => {
        const a = await create({ execution_mode: "durable", graph: waitGraph })
        const started = (await api.post(`/admin/automations/${a.id}/run`, { data: {} }, adminHeaders)).data.run
        await status(a.id, started.id, "waiting")

        const res = await cancel(a.id, started.id)
        expect(res.status).toBe(200)
        const done = await status(a.id, started.id, "canceled")
        expect(done.waiting_until).toBeNull()
        expect(done.node_runs.items.map((n: any) => `${n.node_name}:${n.status}`)).toEqual(["Trigger:success", "Pause:canceled"])

        expect(await resumeDueWaits(getContainer(), new Date(Date.now() + 2 * 3600_000))).toBe(0)
        await sleep(1500)
        expect((await runsOf(a.id)).find((r) => r.id === started.id).status).toBe("canceled")
        expect(reached).not.toContain("after")
      })

      it("takes a pending approval off the approvals list", async () => {
        const a = await create({
          execution_mode: "durable",
          graph: { nodes: [trigger, { id: "p", name: "Approve", type: "approval", parameters: { title: "Ok?" } }], connections: [{ source: "t", target: "p" }] },
        })
        const started = (await api.post(`/admin/automations/${a.id}/run`, { data: {} }, adminHeaders)).data.run
        await status(a.id, started.id, "waiting")
        expect((await api.get("/admin/automation-approvals", adminHeaders)).data.approvals.some((p: any) => p.run_id === started.id)).toBe(true)
        await cancel(a.id, started.id)
        await status(a.id, started.id, "canceled")
        expect((await api.get("/admin/automation-approvals", adminHeaders)).data.approvals.some((p: any) => p.run_id === started.id)).toBe(false)
        const late = await api.post(`/admin/automations/${a.id}/runs/${started.id}/approval`, { decision: "approved" }, adminHeaders).catch((e) => e.response)
        expect(late.status).toBe(400)
      })

      it("stops the run a waiting run_automation node is waiting for", async () => {
        const child = await create({ name: "Child", execution_mode: "durable", graph: waitGraph })
        const parent = await create({
          name: "Parent",
          execution_mode: "simple",
          graph: { nodes: [trigger, { id: "r", name: "Call", type: "run_automation", parameters: { automation_id: child.id, timeout_seconds: 60 } }], connections: [{ source: "t", target: "r" }] },
        })
        const started = api.post(`/admin/automations/${parent.id}/run`, { data: {} }, adminHeaders)
        const childRun = await waitFor(async () => (await runsOf(child.id)).find((r) => r.status === "waiting"))
        const parentRun = await waitFor(async () => (await runsOf(parent.id)).find((r) => r.status === "running"))

        await cancel(parent.id, parentRun.id)
        await started
        await status(child.id, childRun.id, "canceled")
        expect((await runsOf(parent.id))[0].status).toBe("canceled")
      })

      it("stops and deletes several runs at once", async () => {
        const a = await create({ execution_mode: "durable", graph: waitGraph })
        const one = (await api.post(`/admin/automations/${a.id}/run`, { data: {} }, adminHeaders)).data.run
        const two = (await api.post(`/admin/automations/${a.id}/run`, { data: {} }, adminHeaders)).data.run
        await status(a.id, one.id, "waiting")
        await status(a.id, two.id, "waiting")

        const del = await api.post("/admin/automation-runs/bulk", { action: "delete", ids: [one.id, two.id] }, adminHeaders)
        expect(del.data).toMatchObject({ done: 0, skipped: 2 })

        const stopped = await api.post("/admin/automation-runs/bulk", { action: "cancel", ids: [one.id, two.id, "autorun_nope"] }, adminHeaders)
        expect(stopped.data).toMatchObject({ done: 2, skipped: 1 })
        await status(a.id, one.id, "canceled")
        await status(a.id, two.id, "canceled")

        const removed = await api.post("/admin/automation-runs/bulk", { action: "delete", ids: [one.id, two.id] }, adminHeaders)
        expect(removed.data).toMatchObject({ done: 2, skipped: 0 })
        expect(await runsOf(a.id)).toHaveLength(0)
        const bad = await api.post("/admin/automation-runs/bulk", { action: "nuke", ids: ["x"] }, adminHeaders).catch((e) => e.response)
        expect(bad.status).toBe(400)
      })

      it("lists canceled runs under their own status", async () => {
        const a = await create({ execution_mode: "durable", graph: waitGraph })
        const run = (await api.post(`/admin/automations/${a.id}/run`, { data: {} }, adminHeaders)).data.run
        await status(a.id, run.id, "waiting")
        await cancel(a.id, run.id)
        await status(a.id, run.id, "canceled")
        const list = await api.get("/admin/automation-runs?status=canceled", adminHeaders)
        expect(list.data.runs.map((r: any) => r.id)).toContain(run.id)
        expect((await api.get("/admin/automation-runs?status=waiting", adminHeaders)).data.runs.map((r: any) => r.id)).not.toContain(run.id)
      })
    })
  },
})
