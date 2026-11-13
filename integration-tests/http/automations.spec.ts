import { medusaIntegrationTestRunner } from "@medusajs/test-utils"
import { Modules } from "@medusajs/framework/utils"
import { AUTOMATION_MODULE } from "../../src/types"
import { adminHeaders, createAdminUser } from "../helpers/create-admin-user"

jest.setTimeout(240_000)

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

async function waitFor<T>(check: () => Promise<T | undefined>, ms = 15_000) {
  const deadline = Date.now() + ms
  for (;;) {
    const value = await check()
    if (value !== undefined) {
      return value
    }
    if (Date.now() > deadline) {
      throw new Error("Timed out waiting for the condition")
    }
    await sleep(200)
  }
}

const graph = {
  nodes: [
    { id: "t", name: "Trigger", type: "trigger" },
    {
      id: "check",
      name: "Is large",
      type: "if",
      parameters: { condition: "={{ $json.total > $vars.threshold }}" },
    },
    {
      id: "big",
      name: "Large",
      type: "set",
      parameters: { values: { label: "=Large {{ $json.id }}" } },
    },
    { id: "small", name: "Small", type: "set", parameters: { values: { label: "small" } } },
  ],
  connections: [
    { source: "t", target: "check" },
    { source: "check", target: "big", output: "true" },
    { source: "check", target: "small", output: "false" },
  ],
}

medusaIntegrationTestRunner({
  env: { REDIS_URL: process.env.REDIS_URL },
  testSuite: ({ api, getContainer }) => {
    beforeEach(async () => {
      await createAdminUser(getContainer())
    })

    describe("automations", () => {
      it("uses the Redis workflow engine", async () => {
        const engine: any = getContainer().resolve(Modules.WORKFLOW_ENGINE)
        // only the Redis engine keeps a handle to disconnect from Redis
        expect(engine.redisDisconnectHandler_).toBeDefined()
      })

      it("searches, filters and pages the list", async () => {
        const make = (body: Record<string, unknown>) =>
          api.post("/admin/automations", { graph, ...body }, adminHeaders)
        await make({ name: "Tag orders", description: "adds 100% tags" })
        await make({ name: "Welcome email", trigger_type: "event", trigger_event: "customer.created", is_active: true })
        await make({ name: "Order hook", trigger_type: "webhook" })

        const list = async (query: string) =>
          (await api.get(`/admin/automations${query}`, adminHeaders)).data

        expect((await list("")).count).toBe(3)
        expect((await list("?q=order")).automations.map((a: any) => a.name).sort()).toEqual(["Order hook", "Tag orders"])
        // % in the search is literal, not a wildcard
        expect((await list("?q=100%25")).count).toBe(1)
        expect((await list("?q=%25")).count).toBe(1)
        expect((await list("?trigger_type=event")).automations[0].name).toBe("Welcome email")
        expect((await list("?status=active")).count).toBe(1)
        expect((await list("?status=inactive")).count).toBe(2)
        expect((await list("?q=order&status=inactive&trigger_type=webhook")).count).toBe(1)
        // count is the total of the filtered set, not of the page
        const page = await list("?limit=2&offset=2")
        expect(page.count).toBe(3)
        expect(page.automations).toHaveLength(1)
        // values that are not understood are ignored
        expect((await list("?trigger_type=nonsense&status=maybe")).count).toBe(3)
      })

      it("deletes an automation with its runs", async () => {
        const created = await api.post("/admin/automations", { name: "Doomed", graph }, adminHeaders)
        const id = created.data.automation.id
        await api.post(`/admin/automations/${id}/run`, { data: { id: "o1", total: 1 } }, adminHeaders)

        const deleted = await api.delete(`/admin/automations/${id}`, adminHeaders)
        expect(deleted.data).toEqual({ id, object: "automation", deleted: true })

        const list = await api.get("/admin/automations", adminHeaders)
        expect(list.data.automations.map((a: any) => a.id)).not.toContain(id)
        await expect(api.get(`/admin/automations/${id}`, adminHeaders)).rejects.toMatchObject({
          response: { status: 404 },
        })
      })

      it("lists node types", async () => {
        const res = await api.get("/admin/automation-nodes", adminHeaders)
        expect(res.data.node_types.map((n: any) => n.type)).toEqual(
          expect.arrayContaining(["trigger", "set", "if", "http_request", "run_workflow"])
        )
      })

      it("creates, validates, runs and lists runs", async () => {
        const bad = await api
          .post("/admin/automations", { name: "Bad", graph: { nodes: [], connections: [] } }, adminHeaders)
          .catch((e: any) => e.response)
        expect(bad.status).toBe(400)

        const created = await api.post(
          "/admin/automations",
          { name: "Flag large", graph, variables: { threshold: 2000 } },
          adminHeaders
        )
        expect(created.status).toBe(201)
        const id = created.data.automation.id

        const run = await api.post(
          `/admin/automations/${id}/run`,
          { data: { id: "order_1", total: 3900 } },
          adminHeaders
        )
        expect(run.data.run.status).toBe("success")
        expect(run.data.run.version).toBe(1)
        expect(run.data.run.node_runs.items.map((n: any) => n.node_name)).toEqual([
          "Trigger",
          "Is large",
          "Large",
        ])
        expect(run.data.run.node_runs.items[2].output).toEqual({ label: "Large order_1" })

        const runs = await api.get(`/admin/automations/${id}/runs`, adminHeaders)
        expect(runs.data.count).toBe(1)

        // the execution is visible in the Redis-backed workflow engine
        const engine: any = getContainer().resolve(Modules.WORKFLOW_ENGINE)
        const executions = await engine.listWorkflowExecutions({
          workflow_id: "run-automation",
        })
        expect(executions.length).toBeGreaterThan(0)
      })

      it("saves node positions without making a new version, and a changed graph with one", async () => {
        const created = await api.post("/admin/automations", { name: "Editor", graph }, adminHeaders)
        const id = created.data.automation.id
        expect(created.data.automation.version).toBe(1)

        // the same graph with its keys in another order, plus positions
        const reordered = {
          connections: graph.connections.map((c: any) => Object.fromEntries(Object.entries(c).reverse())),
          nodes: graph.nodes.map((n: any) => Object.fromEntries(Object.entries(n).reverse())),
        }
        const layout = { t: { x: 0, y: 0 }, check: { x: 300, y: 40 } }
        const moved = await api.post(
          `/admin/automations/${id}`,
          { graph: reordered, metadata: { layout } },
          adminHeaders
        )
        expect(moved.data.automation.version).toBe(1)
        expect(moved.data.automation.metadata.layout).toEqual(layout)

        const edited = await api.post(
          `/admin/automations/${id}`,
          {
            graph: {
              ...graph,
              nodes: [...graph.nodes, { id: "extra", name: "Extra", type: "set", parameters: {} }],
            },
          },
          adminHeaders
        )
        expect(edited.data.automation.version).toBe(2)
        // positions saved earlier are kept when the request leaves metadata out
        expect(edited.data.automation.metadata.layout).toEqual(layout)
      })

      it("keeps a history of versions that can be read and restored", async () => {
        const created = await api.post("/admin/automations", { name: "History", graph }, adminHeaders)
        const id = created.data.automation.id

        const extra = { id: "extra", name: "Extra", type: "set", parameters: {} }
        await api.post(`/admin/automations/${id}`, { graph: { ...graph, nodes: [...graph.nodes, extra] } }, adminHeaders)
        const changedNodes = graph.nodes.map((n: any) => (n.id === "small" ? { ...n, parameters: { values: { label: "tiny" } } } : n))
        await api.post(`/admin/automations/${id}`, { graph: { ...graph, nodes: changedNodes } }, adminHeaders)

        const list = await api.get(`/admin/automations/${id}/versions`, adminHeaders)
        expect(list.data.current).toBe(3)
        expect(list.data.versions.map((v: any) => v.version)).toEqual([3, 2, 1])
        expect(list.data.versions[0]).toMatchObject({ nodes: 4, summary: "−1 node, 1 changed" })
        expect(list.data.versions[1]).toMatchObject({ nodes: 5, summary: "+1 node" })
        expect(list.data.versions[2].diff.added_nodes).toHaveLength(4)

        const old = await api.get(`/admin/automations/${id}/versions/2`, adminHeaders)
        expect(old.data.version.graph.nodes.map((n: any) => n.id)).toContain("extra")

        const missing = await api.get(`/admin/automations/${id}/versions/9`, adminHeaders).catch((e: any) => e.response)
        expect(missing.status).toBe(404)
        const nan = await api.get(`/admin/automations/${id}/versions/abc`, adminHeaders).catch((e: any) => e.response)
        expect(nan.status).toBe(404)

        // restoring is saving the old graph: it becomes a new version
        const restored = await api.post(`/admin/automations/${id}`, { graph: old.data.version.graph }, adminHeaders)
        expect(restored.data.automation.version).toBe(4)
        const after = await api.get(`/admin/automations/${id}/versions`, adminHeaders)
        expect(after.data.versions[0].nodes).toBe(5)
        expect(after.data.versions.length).toBe(4)
      })

      it("records a failed node", async () => {
        const created = await api.post(
          "/admin/automations",
          {
            name: "Fails",
            graph: {
              nodes: [
                { id: "t", name: "Trigger", type: "trigger" },
                {
                  id: "x",
                  name: "Bad",
                  type: "set",
                  parameters: { values: { v: "={{ $json.constructor }}" } },
                },
              ],
              connections: [{ source: "t", target: "x" }],
            },
          },
          adminHeaders
        )
        const run = await api.post(
          `/admin/automations/${created.data.automation.id}/run`,
          {},
          adminHeaders
        )
        expect(run.data.run.status).toBe("failed")
        expect(run.data.run.error).toContain('Node "Bad" failed')
      })

      it("starts on an event", async () => {
        const created = await api.post(
          "/admin/automations",
          {
            name: "On custom event",
            trigger_type: "event",
            trigger_event: "test.happened",
            is_active: true,
            graph: {
              nodes: [
                { id: "t", name: "Trigger", type: "trigger" },
                { id: "s", name: "Set", type: "set", parameters: { values: { got: "={{ $json.value }}" } } },
              ],
              connections: [{ source: "t", target: "s" }],
            },
          },
          adminHeaders
        )
        const id = created.data.automation.id

        const eventBus = getContainer().resolve(Modules.EVENT_BUS)
        await eventBus.emit({ name: "test.happened", data: { value: 42 } })

        const service: any = getContainer().resolve(AUTOMATION_MODULE)
        const run = await waitFor(async () => {
          const [found] = await service.listAutomationRuns({ automation_id: id })
          return found?.status === "success" ? found : undefined
        })

        expect(run.node_runs.items[1].output).toEqual({ got: 42 })
        expect(run.trigger).toMatchObject({ type: "event", name: "test.happened" })
      })

      it("starts on a webhook only while active, with the right token", async () => {
        const created = await api.post(
          "/admin/automations",
          {
            name: "Hook",
            trigger_type: "webhook",
            is_active: true,
            graph: {
              nodes: [
                { id: "t", name: "Trigger", type: "trigger" },
                { id: "s", name: "Set", type: "set", parameters: { values: { n: "={{ $json.body.n }}" } } },
              ],
              connections: [{ source: "t", target: "s" }],
            },
          },
          adminHeaders
        )
        const { id, webhook_token } = created.data.automation

        const ok = await api.post(`/hooks/automations/${webhook_token}`, { n: 7 })
        expect(ok.data.status).toBe("success")

        const wrong = await api
          .post(`/hooks/automations/not-the-token`, {})
          .catch((e: any) => e.response)
        expect(wrong.status).toBe(404)

        await api.post(`/admin/automations/${id}`, { is_active: false }, adminHeaders)
        const inactive = await api
          .post(`/hooks/automations/${webhook_token}`, {})
          .catch((e: any) => e.response)
        expect(inactive.status).toBe(404)
      })

      it("blocks http_request to internal addresses", async () => {
        const created = await api.post(
          "/admin/automations",
          {
            name: "SSRF",
            graph: {
              nodes: [
                { id: "t", name: "Trigger", type: "trigger" },
                {
                  id: "h",
                  name: "Fetch",
                  type: "http_request",
                  parameters: { url: "http://169.254.169.254/latest/meta-data/" },
                },
              ],
              connections: [{ source: "t", target: "h" }],
            },
          },
          adminHeaders
        )
        const run = await api.post(
          `/admin/automations/${created.data.automation.id}/run`,
          {},
          adminHeaders
        )
        expect(run.data.run.status).toBe("failed")
        expect(run.data.run.error).toContain("not allowed")
      })
    })
  },
})
