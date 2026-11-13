import { medusaIntegrationTestRunner } from "@medusajs/test-utils"
import { AUTOMATION_MODULE } from "../../src/types"
import { adminHeaders, createAdminUser } from "../helpers/create-admin-user"

jest.setTimeout(240_000)

const trigger = { id: "t", name: "Trigger", type: "trigger" }
const failing = {
  nodes: [trigger, { id: "x", name: "Explode", type: "stop", parameters: { fail: true, message: "payment gateway timeout" } }],
  connections: [{ source: "t", target: "x" }],
}

medusaIntegrationTestRunner({
  env: { REDIS_URL: process.env.REDIS_URL },
  testSuite: ({ api, getContainer }) => {
    beforeEach(async () => {
      await createAdminUser(getContainer())
    })

    const service = () => getContainer().resolve(AUTOMATION_MODULE) as any
    const create = async (body: Record<string, unknown>) =>
      (await api.post("/admin/automations", body, adminHeaders)).data.automation
    const run = async (id: string) =>
      (await api.post(`/admin/automations/${id}/run`, { data: {} }, adminHeaders)).data.run
    const list = async (query: Record<string, unknown> = {}) =>
      (await api.get(`/admin/automation-runs?${new URLSearchParams(query as any)}`, adminHeaders)).data

    let billing: any
    let welcome: any
    let failedRun: any
    let okRun: any

    beforeEach(async () => {
      billing = await create({ name: "Billing sync", graph: failing })
      welcome = await create({ name: "Welcome email" })
      failedRun = await run(billing.id)
      okRun = await run(welcome.id)
    })

    describe("GET /admin/automation-runs", () => {
      it("lists runs of every automation, newest first, with the automation's name", async () => {
        const { runs, count } = await list()
        expect(count).toBe(2)
        expect(runs.map((r: any) => r.id)).toEqual([okRun.id, failedRun.id])
        expect(runs[0].automation_name).toBe("Welcome email")
        expect(runs[1].automation_name).toBe("Billing sync")
        // the node log is left out of the list
        expect(runs[0].node_runs).toBeUndefined()
      })

      it("filters by status", async () => {
        expect((await list({ status: "failed" })).runs.map((r: any) => r.id)).toEqual([failedRun.id])
        expect((await list({ status: "success" })).runs.map((r: any) => r.id)).toEqual([okRun.id])
        expect((await list({ status: "waiting" })).count).toBe(0)
        // not a status: ignored
        expect((await list({ status: "bogus" })).count).toBe(2)
      })

      it("filters by date", async () => {
        const hourAgo = new Date(Date.now() - 3_600_000).toISOString()
        const hourAhead = new Date(Date.now() + 3_600_000).toISOString()
        expect((await list({ from: hourAgo })).count).toBe(2)
        expect((await list({ from: hourAhead })).count).toBe(0)
        expect((await list({ to: hourAgo })).count).toBe(0)
        expect((await list({ from: hourAgo, to: hourAhead })).count).toBe(2)
        // a split between the two runs
        const split = new Date(new Date(failedRun.created_at).getTime() + 1).toISOString()
        expect((await list({ from: split })).runs.map((r: any) => r.id)).toEqual([okRun.id])
        expect((await list({ from: "not a date" })).count).toBe(2)
      })

      it("searches the automation name, the run id and the error", async () => {
        expect((await list({ q: "billing" })).runs.map((r: any) => r.id)).toEqual([failedRun.id])
        expect((await list({ q: "gateway" })).runs.map((r: any) => r.id)).toEqual([failedRun.id])
        expect((await list({ q: okRun.id })).runs.map((r: any) => r.id)).toEqual([okRun.id])
        expect((await list({ q: "welcome" })).runs.map((r: any) => r.id)).toEqual([okRun.id])
        expect((await list({ q: "nothing like this" })).count).toBe(0)
      })

      it("matches % and _ in the search literally", async () => {
        expect((await list({ q: "%" })).count).toBe(0)
        // an unescaped _ would match the space in "payment gateway"
        expect((await list({ q: "payment_gateway" })).count).toBe(0)
        expect((await list({ q: "payment gateway" })).count).toBe(1)
      })

      it("combines filters and paginates", async () => {
        expect((await list({ q: "billing", status: "success" })).count).toBe(0)
        const page = await list({ limit: 1, offset: 1 })
        expect(page.count).toBe(2)
        expect(page.runs).toHaveLength(1)
        expect(page.runs[0].id).toBe(failedRun.id)
      })

      it("limits to one automation", async () => {
        expect((await list({ automation_id: welcome.id })).runs.map((r: any) => r.id)).toEqual([okRun.id])
      })
    })

    describe("GET /admin/automations/:id/runs/:runId", () => {
      it("returns the run with its node log", async () => {
        const { run } = (await api.get(`/admin/automations/${billing.id}/runs/${failedRun.id}`, adminHeaders)).data
        expect(run.id).toBe(failedRun.id)
        expect(run.node_runs.items.length).toBeGreaterThan(0)
      })

      it("is a 404 for a run of another automation", async () => {
        const res = await api.get(`/admin/automations/${welcome.id}/runs/${failedRun.id}`, adminHeaders).catch((e) => e.response)
        expect(res.status).toBe(404)
      })
    })
  },
})
