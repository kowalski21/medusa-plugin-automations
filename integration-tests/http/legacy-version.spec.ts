import { medusaIntegrationTestRunner } from "@medusajs/test-utils"
import { dispatchPreparedRun } from "../../src/durable/dispatch"
import { adminHeaders, createAdminUser } from "../helpers/create-admin-user"

jest.setTimeout(120_000)
process.env.AUTOMATIONS_ENCRYPTION_KEY = "e".repeat(64)

const graph = {
  nodes: [{ id: "trigger", name: "Trigger", type: "trigger" }, { id: "log", name: "Log", type: "log", parameters: { label: "hello" } }],
  connections: [{ source: "trigger", target: "log" }],
}

medusaIntegrationTestRunner({
  env: { REDIS_URL: process.env.REDIS_URL },
  testSuite: ({ api, getContainer }) => {
    beforeEach(async () => { await createAdminUser(getContainer()) })
    const service = () => getContainer().resolve("automation") as any
    const create = async () => (await api.post("/admin/automations", { name: "Legacy", trigger_type: "manual", is_active: true, execution_mode: "simple", graph }, adminHeaders)).data.automation
    const snapshots = (id: string) => service().listAutomationVersions({ automation_id: id }, { withDeleted: true })

    it("runs an automation that was made before graph versions were kept, and stores the version it ran", async () => {
      const automation = await create()
      // what an automation from before versions were stored looks like: no snapshot at all
      await service().deleteAutomationVersions((await snapshots(automation.id)).map((s: any) => s.id))
      expect(await snapshots(automation.id)).toHaveLength(0)

      const run = (await api.post(`/admin/automations/${automation.id}/run`, { data: {} }, adminHeaders)).data.run
      expect(run.status).toBe("success")
      const stored = await snapshots(automation.id)
      expect(stored.map((s: any) => s.version)).toContain(automation.version)
      expect(stored.find((s: any) => s.version === automation.version).graph.nodes).toHaveLength(2)
      // and it keeps running
      expect((await api.post(`/admin/automations/${automation.id}/run`, { data: {} }, adminHeaders)).data.run.status).toBe("success")
    })

    it("ends a run whose reserved version is gone for good, instead of retrying it for ever", async () => {
      const automation = await create()
      await service().deleteAutomationVersions((await snapshots(automation.id)).map((s: any) => s.id))
      const stuck = await service().createAutomationRuns({
        automation_id: automation.id, status: "running", execution_mode: "simple", version: 7, trigger: { type: "manual", data: {} },
        node_runs: { items: [] }, start_pending: true, start_retry_at: new Date(),
      })
      await dispatchPreparedRun(getContainer(), stuck.id)
      const after = await service().retrieveAutomationRun(stuck.id)
      expect(after).toMatchObject({ status: "failed", start_pending: false })
      expect(after.error).toContain("version 7) is no longer stored")
    })
  },
})
