import { medusaIntegrationTestRunner } from "@medusajs/test-utils"
import { registerNode } from "../../src/nodes"
import { AUTOMATION_MODULE } from "../../src/types"
import { adminHeaders, createAdminUser } from "../helpers/create-admin-user"

jest.setTimeout(240_000)

const calls: Record<string, number> = {}
let broken = true

registerNode({
  type: "test_once",
  label: "Once",
  execute: ({ parameters }) => {
    calls[parameters.key] = (calls[parameters.key] ?? 0) + 1
    return { output: { done: parameters.key } }
  },
})
registerNode({
  type: "test_unreliable",
  label: "Unreliable",
  execute: () => {
    calls.unreliable = (calls.unreliable ?? 0) + 1
    if (broken) throw new Error("service down")
    return { output: { ok: true } }
  },
})

const trigger = { id: "t", name: "Trigger", type: "trigger" }
const graph = {
  nodes: [
    trigger,
    { id: "a", name: "Charge", type: "test_once", parameters: { key: "charge" } },
    { id: "b", name: "Notify", type: "test_unreliable" },
  ],
  connections: [
    { source: "t", target: "a" },
    { source: "a", target: "b" },
  ],
}

medusaIntegrationTestRunner({
  env: { REDIS_URL: process.env.REDIS_URL },
  testSuite: ({ api, getContainer }) => {
    beforeEach(async () => {
      await createAdminUser(getContainer())
      for (const key of Object.keys(calls)) delete calls[key]
      broken = true
    })

    const service = () => getContainer().resolve(AUTOMATION_MODULE) as any
    const create = async (body: Record<string, unknown> = {}) =>
      (await api.post("/admin/automations", { name: "Retry me", graph, ...body }, adminHeaders)).data.automation
    const run = async (id: string, data: unknown = {}) =>
      (await api.post(`/admin/automations/${id}/run`, { data }, adminHeaders)).data.run
    const retry = (id: string, runId: string) =>
      api.post(`/admin/automations/${id}/runs/${runId}/retry`, {}, adminHeaders)

    describe("retry from the failed node", () => {
      it("continues from the node that failed without repeating the ones that succeeded", async () => {
        const automation = await create()
        const failed = await run(automation.id, { order: 7 })
        expect(failed.status).toBe("failed")

        broken = false
        const retried = (await retry(automation.id, failed.id)).data.run

        expect(retried.id).not.toBe(failed.id)
        expect(retried.status).toBe("success")
        expect(retried.trigger.retry_of).toBe(failed.id)
        expect(retried.trigger.data).toEqual({ order: 7 })
        expect(calls.charge).toBe(1) // charged once, not twice
        expect(calls.unreliable).toBe(2)

        const items = retried.node_runs.items
        expect(items.map((n: any) => [n.node_id, n.reused ?? false])).toEqual([
          ["t", true],
          ["a", true],
          ["b", false],
        ])
        // the failed run is left as it was
        const original = await service().retrieveAutomationRun(failed.id)
        expect(original.status).toBe("failed")
      })

      it("can fail again and be retried again", async () => {
        const automation = await create()
        const failed = await run(automation.id)
        const second = (await retry(automation.id, failed.id)).data.run
        expect(second.status).toBe("failed")
        broken = false
        const third = (await retry(automation.id, second.id)).data.run
        expect(third.status).toBe("success")
        expect(calls.charge).toBe(1)
      })

      it("uses the version the run had, even after the automation was edited", async () => {
        const automation = await create()
        const failed = await run(automation.id)
        await api.post(
          `/admin/automations/${automation.id}`,
          { graph: { nodes: [trigger], connections: [] } },
          adminHeaders
        )
        broken = false
        const retried = (await retry(automation.id, failed.id)).data.run
        expect(retried.status).toBe("success")
        expect(retried.version).toBe(failed.version)
        expect(retried.node_runs.items.map((n: any) => n.node_id)).toEqual(["t", "a", "b"])
      })

      it("refuses a run that did not fail", async () => {
        broken = false
        const automation = await create()
        const ok = await run(automation.id)
        expect(ok.status).toBe("success")
        const res = await retry(automation.id, ok.id).catch((e) => e.response)
        expect(res.status).toBe(400)
      })

      it("refuses a run of another automation", async () => {
        const a = await create()
        const b = await create({ name: "Other" })
        const failed = await run(a.id)
        const res = await retry(b.id, failed.id).catch((e) => e.response)
        expect(res.status).toBe(404)
      })

      it("refuses a durable run, which was rolled back", async () => {
        const automation = await create({ execution_mode: "durable", is_active: true })
        const failed = await run(automation.id)
        for (let i = 0; i < 60; i++) {
          if ((await service().retrieveAutomationRun(failed.id)).status === "failed") break
          await new Promise((r) => setTimeout(r, 200))
        }
        const res = await retry(automation.id, failed.id).catch((e) => e.response)
        expect(res.status).toBe(400)
        expect(JSON.stringify(res.data)).toMatch(/durable/)
      })
    })
  },
})
