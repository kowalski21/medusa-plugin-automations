import { medusaIntegrationTestRunner } from "@medusajs/test-utils"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { deleteOldRuns } from "../../src/retention"
import { AUTOMATION_MODULE } from "../../src/types"
import { adminHeaders, createAdminUser } from "../helpers/create-admin-user"

jest.setTimeout(240_000)

const DAY = 86_400_000

medusaIntegrationTestRunner({
  env: { REDIS_URL: process.env.REDIS_URL },
  testSuite: ({ api, getContainer }) => {
    beforeEach(async () => {
      await createAdminUser(getContainer())
    })

    const service = () => getContainer().resolve(AUTOMATION_MODULE) as any
    const backdate = (runId: string, days: number) =>
      getContainer()
        .resolve(ContainerRegistrationKeys.PG_CONNECTION)("automation_run")
        .where({ id: runId })
        .update({ created_at: new Date(Date.now() - days * DAY) })

    const makeRun = async (automationId: string, status: string) =>
      service().createAutomationRuns({
        automation_id: automationId,
        status,
        trigger: { type: "manual", data: {} },
        node_runs: { items: [] },
        ...(status === "success" || status === "failed" ? { finished_at: new Date() } : {}),
      })

    describe("run retention", () => {
      it("deletes finished runs older than the period and keeps everything else", async () => {
        const automation = (await api.post("/admin/automations", { name: "Retained" }, adminHeaders)).data.automation

        const oldOk = await makeRun(automation.id, "success")
        const oldFailed = await makeRun(automation.id, "failed")
        const oldRunning = await makeRun(automation.id, "running")
        const oldWaiting = await makeRun(automation.id, "waiting")
        const recentOk = await makeRun(automation.id, "success")
        const justInside = await makeRun(automation.id, "failed")

        for (const run of [oldOk, oldFailed, oldRunning, oldWaiting]) await backdate(run.id, 45)
        await backdate(justInside.id, 29)

        const deleted = await deleteOldRuns(getContainer(), 30)
        expect(deleted).toBe(2)

        const left = (await service().listAutomationRuns({ automation_id: automation.id }, { select: ["id"] })).map((r: any) => r.id)
        expect(left.sort()).toEqual([oldRunning.id, oldWaiting.id, recentOk.id, justInside.id].sort())
        // the automation itself is untouched
        expect((await service().retrieveAutomation(automation.id)).id).toBe(automation.id)
      })

      it("deletes nothing when there is nothing old", async () => {
        const automation = (await api.post("/admin/automations", { name: "Fresh" }, adminHeaders)).data.automation
        await makeRun(automation.id, "success")
        expect(await deleteOldRuns(getContainer(), 30)).toBe(0)
      })

      it("works through more than one batch", async () => {
        const automation = (await api.post("/admin/automations", { name: "Backlog" }, adminHeaders)).data.automation
        const ids: string[] = []
        for (let i = 0; i < 12; i++) ids.push((await makeRun(automation.id, "success")).id)
        await getContainer()
          .resolve(ContainerRegistrationKeys.PG_CONNECTION)("automation_run")
          .whereIn("id", ids)
          .update({ created_at: new Date(Date.now() - 60 * DAY) })
        // small batches, so the loop has to go round several times
        expect(await deleteOldRuns(getContainer(), 30, new Date(), 5)).toBe(12)
        expect(await service().listAutomationRuns({ automation_id: automation.id })).toHaveLength(0)
      })

      it("keeps pending commands and child identities until the parent finishes", async () => {
        const automation = (await api.post("/admin/automations", { name: "Protected" }, adminHeaders)).data.automation
        const parent = await makeRun(automation.id, "waiting")
        const child = await service().createAutomationRuns({
          automation_id: automation.id, status: "success", trigger: { type: "manual", data: {} },
          node_runs: { items: [] }, start_key: `${parent.id}:child:0`,
        })
        const pending = await service().createAutomationRuns({
          automation_id: automation.id, status: "success", trigger: { type: "manual", data: {} },
          node_runs: { items: [] }, resume_command: "pending", resume_retry_at: new Date(),
        })
        const unrelated = await makeRun(automation.id, "success")
        for (const run of [child, pending, unrelated]) await backdate(run.id, 45)
        // Tiny batches exercise pagination past protected child rows.
        expect(await deleteOldRuns(getContainer(), 30, new Date(), 1)).toBe(1)
        expect((await service().retrieveAutomationRun(child.id)).id).toBe(child.id)
        expect((await service().retrieveAutomationRun(pending.id)).id).toBe(pending.id)
        await service().updateAutomationRuns({ id: parent.id, status: "success" })
        expect(await deleteOldRuns(getContainer(), 30, new Date(), 1)).toBe(1)
      })

      it("reports the retention period with the run list", async () => {
        const body = (await api.get("/admin/automation-runs", adminHeaders)).data
        expect(body.retention_days).toBe(30)
      })
    })
  },
})
