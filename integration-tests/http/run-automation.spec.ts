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
    const nodeRuns = async (runId: string) =>
      (await service().retrieveAutomationRun(runId)).node_runs.items as any[]

    /** child: doubles `n` */
    const makeChild = (extra: Record<string, unknown> = {}) =>
      create({
        name: "Child",
        ...extra,
        graph: {
          nodes: [
            trigger,
            { id: "s", name: "Double", type: "set", parameters: { values: { doubled: "={{ $json.n * 2 }}" } } },
          ],
          connections: [{ source: "t", target: "s" }],
        },
      })

    const makeParent = (childId: string, parameters: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) =>
      create({
        name: "Parent",
        ...extra,
        graph: {
          nodes: [
            trigger,
            { id: "r", name: "Call", type: "run_automation", parameters: { automation_id: childId, ...parameters } },
          ],
          connections: [{ source: "t", target: "r" }],
        },
      })

    describe("run_automation node", () => {
      it("runs another automation and outputs its last node's result", async () => {
        const child = await makeChild()
        const parent = await makeParent(child.id, { input: { n: 21 } })

        const result = await run(parent.id)
        expect(result.status).toBe("success")

        const call = (await nodeRuns(result.id)).find((n) => n.node_id === "r")
        expect(call.output).toMatchObject({ doubled: 42 })

        const childRuns = await service().listAutomationRuns({ automation_id: child.id })
        expect(childRuns).toHaveLength(1)
        expect(childRuns[0].trigger.type).toBe("automation")
        expect(childRuns[0].trigger.parent.automation_id).toBe(parent.id)
        expect(childRuns[0].trigger.parent.run_id).toBe(result.id)
      })

      it("passes its own input on when no input is set", async () => {
        const child = await makeChild()
        const parent = await makeParent(child.id)
        const result = await run(parent.id, { n: 5 })
        const call = (await nodeRuns(result.id)).find((n) => n.node_id === "r")
        expect(call.output).toMatchObject({ doubled: 10 })
      })

      it("fails the parent when the child fails", async () => {
        const child = await create({
          name: "Failing",
          graph: {
            nodes: [trigger, { id: "x", name: "Stop", type: "stop", parameters: { fail: true, message: "nope" } }],
            connections: [{ source: "t", target: "x" }],
          },
        })
        const parent = await makeParent(child.id)
        const result = await run(parent.id)
        expect(result.status).toBe("failed")
        expect(result.error).toMatch(/failed/)
        expect(result.error).toMatch(/nope/)
      })

      it("does not wait when wait is off", async () => {
        const child = await makeChild()
        const parent = await makeParent(child.id, { wait: false, input: { n: 1 } })
        const result = await run(parent.id)
        expect(result.status).toBe("success")
        const call = (await nodeRuns(result.id)).find((n) => n.node_id === "r")
        expect(call.output).toMatchObject({ started: true, automation_id: child.id })
        // the child still runs on its own
        for (let i = 0; i < 50; i++) {
          if ((await service().listAutomationRuns({ automation_id: child.id })).length) break
          await sleep(200)
        }
        expect(await service().listAutomationRuns({ automation_id: child.id })).toHaveLength(1)
      })

      it("runs an inactive automation", async () => {
        const child = await makeChild({ is_active: false })
        expect(child.is_active).toBe(false)
        const parent = await makeParent(child.id, { input: { n: 2 } })
        expect((await run(parent.id)).status).toBe("success")
      })

      it("refuses an automation that runs itself", async () => {
        const self = await create({ name: "Self" })
        await api.post(
          `/admin/automations/${self.id}`,
          {
            graph: {
              nodes: [trigger, { id: "r", name: "Call", type: "run_automation", parameters: { automation_id: self.id } }],
              connections: [{ source: "t", target: "r" }],
            },
          },
          adminHeaders
        )
        const result = await run(self.id)
        expect(result.status).toBe("failed")
        expect(result.error).toMatch(/cannot run itself/)
      })

      it("stops a loop between two automations", async () => {
        const a = await create({ name: "Loop A" })
        const b = await create({ name: "Loop B" })
        const calls = (target: string) => ({
          nodes: [trigger, { id: "r", name: "Call", type: "run_automation", parameters: { automation_id: target } }],
          connections: [{ source: "t", target: "r" }],
        })
        await api.post(`/admin/automations/${a.id}`, { graph: calls(b.id) }, adminHeaders)
        await api.post(`/admin/automations/${b.id}`, { graph: calls(a.id) }, adminHeaders)
        const result = await run(a.id)
        expect(result.status).toBe("failed")
        expect(result.error).toMatch(/already running in this chain/)
      })

      it("fails when the automation does not exist", async () => {
        const parent = await makeParent("auto_missing")
        const result = await run(parent.id)
        expect(result.status).toBe("failed")
        expect(result.error).toMatch(/does not exist/)
      })

      it("works from a durable parent", async () => {
        const child = await makeChild()
        const parent = await makeParent(child.id, { input: { n: 4 } }, { execution_mode: "durable", is_active: true })
        const result = await run(parent.id)
        for (let i = 0; i < 100; i++) {
          const r = await service().retrieveAutomationRun(result.id)
          if (r.status !== "running" && r.status !== "waiting") break
          await sleep(200)
        }
        const finished = await service().retrieveAutomationRun(result.id)
        expect(finished.status).toBe("success")
        const call = finished.node_runs.items.find((n: any) => n.node_id === "r")
        expect(call.output).toMatchObject({ doubled: 8 })
      })
    })
  },
})
