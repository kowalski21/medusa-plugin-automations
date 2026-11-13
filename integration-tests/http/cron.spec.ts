import { medusaIntegrationTestRunner } from "@medusajs/test-utils"
import { AUTOMATION_MODULE } from "../../src/types"
import { fireDueCrons } from "../../src/scheduling"
import { adminHeaders, createAdminUser } from "../helpers/create-admin-user"

jest.setTimeout(240_000)

medusaIntegrationTestRunner({
  env: { REDIS_URL: process.env.REDIS_URL },
  testSuite: ({ api, getContainer }) => {
    beforeEach(async () => {
      await createAdminUser(getContainer())
    })

    const create = async (body: Record<string, unknown>) =>
      (await api.post("/admin/automations", { name: "Cron", ...body }, adminHeaders)).data.automation
    const service = () => getContainer().resolve(AUTOMATION_MODULE) as any
    const runsOf = (id: string) => service().listAutomationRuns({ automation_id: id })

    describe("cron triggers", () => {
      it("schedules an active cron automation and starts it when due", async () => {
        const a = await create({ trigger_type: "cron", trigger_cron: "*/5 * * * *", is_active: true })
        expect(a.next_run_at).toBeTruthy()

        const future = new Date(new Date(a.next_run_at).getTime() + 1000)
        expect(await fireDueCrons(getContainer(), future)).toBe(1)

        const runs = await runsOf(a.id)
        expect(runs).toHaveLength(1)
        expect(runs[0].trigger.type).toBe("cron")
        expect(runs[0].trigger.data.cron).toBe("*/5 * * * *")

        // the next time moved on, so the same tick does not fire twice
        const after = await service().retrieveAutomation(a.id)
        expect(new Date(after.next_run_at).getTime()).toBeGreaterThan(future.getTime())
        expect(await fireDueCrons(getContainer(), future)).toBe(0)
      })

      it("skips a tick missed by more than the grace period", async () => {
        const a = await create({ trigger_type: "cron", trigger_cron: "0 * * * *", is_active: true })
        const muchLater = new Date(new Date(a.next_run_at).getTime() + 3 * 3600_000)
        expect(await fireDueCrons(getContainer(), muchLater)).toBe(0)
        expect(await runsOf(a.id)).toHaveLength(0)
        const after = await service().retrieveAutomation(a.id)
        expect(new Date(after.next_run_at).getTime()).toBeGreaterThan(muchLater.getTime())
      })

      it("has no schedule while inactive, and gets one when activated", async () => {
        const a = await create({ trigger_type: "cron", trigger_cron: "0 9 * * *", trigger_timezone: "Europe/Berlin" })
        expect(a.next_run_at).toBeNull()
        const on = (await api.post(`/admin/automations/${a.id}`, { is_active: true }, adminHeaders)).data.automation
        expect(on.next_run_at).toBeTruthy()
        const off = (await api.post(`/admin/automations/${a.id}`, { is_active: false }, adminHeaders)).data.automation
        expect(off.next_run_at).toBeNull()
      })

      it("clears the schedule when the trigger changes away from cron", async () => {
        const a = await create({ trigger_type: "cron", trigger_cron: "0 9 * * *", is_active: true })
        const b = (await api.post(`/admin/automations/${a.id}`, { trigger_type: "manual" }, adminHeaders)).data.automation
        expect(b.next_run_at).toBeNull()
        expect(b.trigger_cron).toBeNull()
      })

      it("rejects bad schedules", async () => {
        for (const body of [
          { trigger_type: "cron" },
          { trigger_type: "cron", trigger_cron: "* * * * * *" },
          { trigger_type: "cron", trigger_cron: "* * * * *", trigger_timezone: "Mars/Base" },
        ]) {
          const res = await api.post("/admin/automations", { name: "x", ...body }, adminHeaders).catch((e) => e.response)
          expect(res.status).toBe(400)
        }
      })

      it("previews upcoming times", async () => {
        const ok = (await api.get("/admin/automations/cron-preview?cron=0%209%20*%20*%20*&timezone=UTC", adminHeaders)).data
        expect(ok.valid).toBe(true)
        expect(ok.next).toHaveLength(5)
        const bad = (await api.get("/admin/automations/cron-preview?cron=nope", adminHeaders)).data
        expect(bad.valid).toBe(false)
        expect(bad.error).toBeTruthy()
      })
    })
  },
})
