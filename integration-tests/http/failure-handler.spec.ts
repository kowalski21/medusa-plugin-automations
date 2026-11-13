import { medusaIntegrationTestRunner } from "@medusajs/test-utils"
import { AUTOMATION_MODULE } from "../../src/types"
import { adminHeaders, createAdminUser } from "../helpers/create-admin-user"

jest.setTimeout(240_000)

const trigger = { id: "t", name: "Trigger", type: "trigger" }
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

medusaIntegrationTestRunner({
  env: { REDIS_URL: process.env.REDIS_URL },
  testSuite: ({ api, getContainer }) => {
    beforeEach(async () => {
      await createAdminUser(getContainer())
    })

    const service = () => getContainer().resolve(AUTOMATION_MODULE) as any
    const create = async (body: Record<string, unknown>) =>
      (await api.post("/admin/automations", { name: "A", ...body }, adminHeaders)).data.automation
    const run = async (id: string, data: unknown = {}) =>
      (await api.post(`/admin/automations/${id}/run`, { data }, adminHeaders)).data.run
    const failing = {
      nodes: [trigger, { id: "x", name: "Explode", type: "stop", parameters: { fail: true, message: "kaboom" } }],
      connections: [{ source: "t", target: "x" }],
    }
    const handlerGraph = {
      nodes: [trigger, { id: "l", name: "Note", type: "log", parameters: { label: "handled" } }],
      connections: [{ source: "t", target: "l" }],
    }
    const waitForRuns = async (automationId: string, count = 1) => {
      for (let i = 0; i < 60; i++) {
        const runs = await service().listAutomationRuns({ automation_id: automationId })
        if (runs.length >= count && runs.every((r: any) => r.status !== "running")) return runs
        await sleep(200)
      }
      return service().listAutomationRuns({ automation_id: automationId })
    }

    describe("failure handler", () => {
      it("runs the handler when a run fails, with the error and the failed run", async () => {
        const handler = await create({ name: "Handler", graph: handlerGraph })
        const main = await create({ name: "Main", graph: failing, error_automation_id: handler.id })

        const failed = await run(main.id)
        expect(failed.status).toBe("failed")

        const [handled] = await waitForRuns(handler.id)
        expect(handled.status).toBe("success")
        expect(handled.trigger.type).toBe("automation")
        expect(handled.trigger.name).toBe("failure")
        expect(handled.trigger.data.automation).toEqual({ id: main.id, name: "Main" })
        expect(handled.trigger.data.run.id).toBe(failed.id)
        expect(handled.trigger.data.run.error).toMatch(/kaboom/)
        expect(handled.trigger.data.failed_node).toMatchObject({ id: "x", name: "Explode", type: "stop" })
        expect(handled.trigger.parent).toMatchObject({ automation_id: main.id, run_id: failed.id })
      })

      it("does not run the handler when the run succeeds", async () => {
        const handler = await create({ name: "Handler", graph: handlerGraph })
        const main = await create({ name: "Fine", error_automation_id: handler.id })
        expect((await run(main.id)).status).toBe("success")
        await sleep(500)
        expect(await service().listAutomationRuns({ automation_id: handler.id })).toHaveLength(0)
      })

      it("does nothing when no handler is set", async () => {
        const main = await create({ name: "Main", graph: failing })
        expect((await run(main.id)).status).toBe("failed")
      })

      it("does not loop when the handler fails and points back", async () => {
        const a = await create({ name: "A", graph: failing })
        const b = await create({ name: "B", graph: failing, error_automation_id: a.id })
        await api.post(`/admin/automations/${a.id}`, { error_automation_id: b.id }, adminHeaders)

        await run(a.id)
        await sleep(2500)
        // A failed -> B (handler) ran and failed -> its handler A is already in the chain, so it stops
        expect(await service().listAutomationRuns({ automation_id: b.id })).toHaveLength(1)
        expect(await service().listAutomationRuns({ automation_id: a.id })).toHaveLength(1)
      })

      it("refuses a handler that is missing or is the automation itself", async () => {
        const a = await create({ name: "A" })
        const missing = await api.post(`/admin/automations/${a.id}`, { error_automation_id: "auto_nope" }, adminHeaders).catch((e) => e.response)
        expect(missing.status).toBe(400)
        const self = await api.post(`/admin/automations/${a.id}`, { error_automation_id: a.id }, adminHeaders).catch((e) => e.response)
        expect(self.status).toBe(400)
        const onCreate = await api.post("/admin/automations", { name: "x", error_automation_id: "auto_nope" }, adminHeaders).catch((e) => e.response)
        expect(onCreate.status).toBe(400)
      })

      it("can be removed again", async () => {
        const handler = await create({ name: "Handler" })
        const a = await create({ name: "A", error_automation_id: handler.id })
        expect(a.error_automation_id).toBe(handler.id)
        const cleared = (await api.post(`/admin/automations/${a.id}`, { error_automation_id: null }, adminHeaders)).data.automation
        expect(cleared.error_automation_id).toBeNull()
      })

      it("works for a durable automation", async () => {
        const handler = await create({ name: "Handler", graph: handlerGraph })
        const main = await create({
          name: "Durable main",
          execution_mode: "durable",
          is_active: true,
          error_automation_id: handler.id,
          graph: { nodes: [trigger, { id: "x", name: "Explode", type: "stop", parameters: { fail: true, message: "boom" } }], connections: [{ source: "t", target: "x" }] },
        })
        await run(main.id)
        const [handled] = await waitForRuns(handler.id)
        expect(handled).toBeTruthy()
        expect(handled.trigger.data.run.error).toMatch(/boom/)
      })
    })
  },
})
