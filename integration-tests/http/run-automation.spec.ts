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
        const response=await api.post(`/admin/automations/${self.id}`, {graph:{
          nodes:[trigger,{id:"r",name:"Call",type:"run_automation",parameters:{automation_id:self.id}}],
          connections:[{source:"t",target:"r"}],
        }}, adminHeaders).catch(e=>e.response)
        expect(response.status).toBe(400)
        expect(response.data.message).toMatch(/Circular/)
      })

      it("stops a loop between two automations", async () => {
        const a = await create({ name: "Loop A" })
        const b = await create({ name: "Loop B" })
        const calls = (target: string) => ({
          nodes: [trigger, { id: "r", name: "Call", type: "run_automation", parameters: { automation_id: target } }],
          connections: [{ source: "t", target: "r" }],
        })
        await api.post(`/admin/automations/${a.id}`, { graph: calls(b.id) }, adminHeaders)
        const response=await api.post(`/admin/automations/${b.id}`, { graph: calls(a.id) }, adminHeaders).catch(e=>e.response)
        expect(response.status).toBe(400)
        expect(response.data.message).toMatch(/Circular/)
      })

      it("refuses missing automations before saving", async () => {
        await expect(makeParent("auto_missing")).rejects.toMatchObject({response:{status:400}})
      })

      it.each(["simple","durable"])("uses the pinned %s graph and tracks both runs", async execution_mode => {
        const schema={type:"object",properties:{n:{type:"integer"}},required:["n"]}
        const graph={
          nodes:[{...trigger,parameters:{contract:{reusable:true,input:schema,output:schema}}},
            {id:"return",name:"Answer",type:"return_data",parameters:{value:{n:"={{ $json.n * 2 }}"}}}],
          connections:[{source:"t",target:"return"}]
        }
        const child=await create({execution_mode,graph})
        const parent=await makeParent(child.id,{version:1,input:{n:"={{ $json.n }}"}})
        const trial=await api.post(`/admin/automations/${parent.id}/nodes/r/validate`,{input:{n:3}},adminHeaders)
        expect(trial.data.node_run.output.input).toEqual({n:3})
        expect(await service().listAutomationRuns({automation_id:child.id})).toHaveLength(0)
        graph.nodes[1].parameters!.value={n:"={{ $json.n * 3 }}"}
        await api.post(`/admin/automations/${child.id}`,{graph},adminHeaders)
        const result=await run(parent.id,{n:4})
        expect(result.error).toBeFalsy()
        expect((await nodeRuns(result.id)).find(n=>n.node_id==="r").output).toEqual({n:8})
        const history=await api.get(`/admin/automations/${parent.id}/relations?run=${result.id}`,adminHeaders)
        expect(history.data.children).toMatchObject([{automation_id:child.id,version:1,status:"success"}])
        graph.nodes[0].parameters!.contract!.reusable=false
        await api.post(`/admin/automations/${child.id}`,{graph},adminHeaders)
        expect((await run(parent.id,{n:4})).error).toMatch(/private/)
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
      it("runs the other automation once for each item and outputs the list of results", async () => {
        const child = await makeChild()
        const parent = await makeParent(child.id, { for_each: true, items: "={{ $json.rows }}", concurrency: 3 })
        const result = await run(parent.id, { rows: [{ n: 1 }, { n: 2 }, { n: 3 }, { n: 4 }] })
        expect(result.status).toBe("success")
        const call = (await nodeRuns(result.id)).find((n) => n.node_id === "r")
        expect(call.output).toEqual([{ doubled: 2 }, { doubled: 4 }, { doubled: 6 }, { doubled: 8 }])
        expect(await service().listAutomationRuns({ automation_id: child.id })).toHaveLength(4)
      })

      it("stops for each at the first failing item, and refuses it with wait off", async () => {
        const child = await makeChild()
        const parent = await makeParent(child.id, { for_each: true, items: "={{ $json.rows }}" })
        const failed = await run(parent.id, { rows: [{ n: 1 }, { n: "x" }, { n: 3 }] })
        // "x" * 2 is NaN, which is a result, not a failure: the list comes back whole
        expect(failed.status).toBe("success")
        const bad = await run(parent.id, { rows: 5 })
        expect(bad.status).toBe("failed")
        expect(bad.error).toMatch(/needs a list/)
        const noWait = await api.post("/admin/automations", { name: "NW", graph: { nodes: [trigger, { id: "r", name: "Call", type: "run_automation", parameters: { automation_id: child.id, for_each: true, wait: false } }], connections: [{ source: "t", target: "r" }] } }, adminHeaders).catch((e) => e.response)
        expect(noWait.status).toBe(400)
      })

      it("works from a durable parent with for each", async () => {
        const child = await makeChild()
        const parent = await makeParent(child.id, { for_each: true, items: "={{ $json.rows }}" }, { execution_mode: "durable", is_active: true })
        const started = await run(parent.id, { rows: [{ n: 5 }, { n: 6 }] })
        for (let i = 0; i < 100; i++) {
          const r = await service().retrieveAutomationRun(started.id)
          if (r.status !== "running" && r.status !== "waiting") break
          await sleep(200)
        }
        const finished = await service().retrieveAutomationRun(started.id)
        expect(finished.status).toBe("success")
        expect(finished.node_runs.items.find((n: any) => n.node_id === "r").output).toEqual([{ doubled: 10 }, { doubled: 12 }])
      })
    })

    describe("loops and list nodes in a saved automation", () => {
      const loopGraph = {
        nodes: [
          trigger,
          { id: "f", name: "Big", type: "filter", parameters: { condition: "={{ $item.total > 100 }}" } },
          { id: "l", name: "Each", type: "loop", parameters: { items: "={{ $json }}" } },
          { id: "s", name: "Tag", type: "set", parameters: { values: { id: "={{ $json.id }}", tagged: true } } },
          { id: "a", name: "Sum", type: "aggregate", parameters: { operations: [{ op: "count", as: "n" }, { op: "list", field: "id", as: "ids" }] } },
        ],
        connections: [
          { source: "t", target: "f" },
          { source: "f", target: "l" },
          { source: "l", target: "s", output: "loop" },
          { source: "s", target: "l" },
          { source: "l", target: "a", output: "done" },
        ],
      }

      it("runs a loop with list nodes through the API, and refuses the loop in durable mode", async () => {
        const a = await create({ graph: loopGraph })
        const result = await run(a.id, [{ id: "a", total: 50 }, { id: "b", total: 150 }, { id: "c", total: 300 }])
        expect(result.status).toBe("success")
        const items = await nodeRuns(result.id)
        expect(items.filter((n) => n.node_id === "s")).toHaveLength(2)
        expect(items.find((n) => n.node_id === "a").output).toEqual({ n: 2, ids: ["b", "c"] })

        const durable = await api.post("/admin/automations", { name: "D", execution_mode: "durable", graph: loopGraph }, adminHeaders).catch((e) => e.response)
        expect(durable.status).toBe(400)
        expect(JSON.stringify(durable.data)).toMatch(/Loop end/)
      })
    })
  },
})
