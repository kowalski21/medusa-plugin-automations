import { medusaIntegrationTestRunner } from "@medusajs/test-utils"
import { registerNode } from "../../src/nodes"
import { adminHeaders, createAdminUser } from "../helpers/create-admin-user"

jest.setTimeout(240_000)

const calls: Record<string, number> = {}
registerNode({
  type: "test_node_run",
  label: "Count",
  execute: ({ parameters, input }) => {
    calls[parameters.key] = (calls[parameters.key] ?? 0) + 1
    return { output: { key: parameters.key, saw: input } }
  },
})

const graph = {
  nodes: [
    { id: "t", name: "Trigger", type: "trigger" },
    { id: "a", name: "Fetch", type: "test_node_run", parameters: { key: "a" }, pinned: { output: { sample: true } } },
    { id: "b", name: "Use", type: "test_node_run", parameters: { key: "b" } },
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
    })
    const create = async (g: unknown = graph) =>
      (await api.post("/admin/automations", { name: "Pins", graph: g }, adminHeaders)).data.automation

    describe("pinned data and single node runs", () => {
      it("keeps a pin when saving and returns it", async () => {
        const a = await create()
        const fetched = (await api.get(`/admin/automations/${a.id}`, adminHeaders)).data.automation
        expect(fetched.graph.nodes[1].pinned).toEqual({ output: { sample: true } })
      })

      it("a test run uses the pin, a real run does not", async () => {
        const a = await create()
        const run = (await api.post(`/admin/automations/${a.id}/run`, { data: {} }, adminHeaders)).data.run
        expect(run.status).toBe("success")
        expect(calls.a).toBeUndefined()
        expect(calls.b).toBe(1)
        expect(run.node_runs.items[1].pinned).toBe(true)
      })

      it("runs one node with the pinned input, then with the last run's input", async () => {
        const a = await create()
        const first = (await api.post(`/admin/automations/${a.id}/nodes/b/run`, {}, adminHeaders)).data
        expect(first.input_source).toBe("pinned")
        expect(first.node_run.output).toEqual({ key: "b", saw: { sample: true } })

        const plain = await create({ ...graph, nodes: graph.nodes.map(({ pinned, ...n }: any) => n) })
        await api.post(`/admin/automations/${plain.id}/run`, { data: { n: 1 } }, adminHeaders)
        const second = (await api.post(`/admin/automations/${plain.id}/nodes/b/run`, {}, adminHeaders)).data
        expect(second.input_source).toBe("last_run")
        expect(second.node_run.output.saw).toEqual({ key: "a", saw: { n: 1 } })
      })

      it("tries unsaved settings and rejects an unknown node", async () => {
        const a = await create()
        const r = (await api.post(`/admin/automations/${a.id}/nodes/b/run`, { parameters: { key: "edited" } }, adminHeaders)).data
        expect(r.node_run.output.key).toBe("edited")
        const missing = await api.post(`/admin/automations/${a.id}/nodes/nope/run`, {}, adminHeaders).catch((e) => e.response)
        expect(missing.status).toBe(404)
      })
    })
  },
})
