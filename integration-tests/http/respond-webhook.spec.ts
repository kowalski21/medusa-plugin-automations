import { medusaIntegrationTestRunner } from "@medusajs/test-utils"
import { resumeDueWaits } from "../../src/durable"
import { adminHeaders, createAdminUser } from "../helpers/create-admin-user"

jest.setTimeout(240_000)

const respondGraph = (extra: Record<string, unknown> = {}) => ({
  nodes: [
    { id: "t", name: "Trigger", type: "trigger" },
    { id: "r", name: "Respond", type: "respond_to_webhook", parameters: { status: 201, headers: { "X-Made-By": "automation", "Set-Cookie": "a=b" }, body: { got: "={{ $json.body.n }}" }, ...extra } },
    { id: "s", name: "After", type: "set", parameters: { values: { done: true } } },
  ],
  connections: [{ source: "t", target: "r" }, { source: "r", target: "s" }],
})

medusaIntegrationTestRunner({
  env: { REDIS_URL: process.env.REDIS_URL },
  testSuite: ({ api, getContainer }) => {
    const create = async (body: Record<string, unknown>) =>
      (await api.post("/admin/automations", { name: "Respond", is_active: true, ...body }, adminHeaders)).data.automation
    const hit = (token: string, body: unknown) => api.post(`/hooks/automations/${token}`, body).catch((e) => e.response)

    beforeEach(async () => {
      await createAdminUser(getContainer())
    })

    describe("respond to webhook", () => {
      it("answers the caller with what the node says, and strips headers that are not allowed", async () => {
        const a = await create({ triggers: [{ type: "webhook", respond: "from_node" }], graph: respondGraph() })
        expect(a.triggers[0]).toMatchObject({ type: "webhook", respond: "from_node" })
        const res = await hit(a.webhook_token, { n: 7 })
        expect(res.status).toBe(201)
        expect(res.data).toEqual({ got: 7 })
        expect(res.headers["x-made-by"]).toBe("automation")
        expect(res.headers["set-cookie"]).toBeUndefined()
        const runs = (await api.get(`/admin/automations/${a.id}/runs`, adminHeaders)).data.runs
        expect(runs[0].status).toBe("success")
        expect(runs[0].node_runs.items.map((n: any) => n.node_name)).toEqual(["Trigger", "Respond", "After"])
      })

      it("sends text as text", async () => {
        const a = await create({ triggers: [{ type: "webhook", respond: "from_node" }], graph: respondGraph({ body: "pong", headers: {} }) })
        const res = await hit(a.webhook_token, {})
        expect(res.status).toBe(201)
        expect(res.data).toBe("pong")
        expect(res.headers["content-type"]).toMatch(/text\/plain/)
      })

      it("keeps answering at once with the run id when not asked to wait, and without a respond node", async () => {
        const plain = await create({ triggers: [{ type: "webhook" }], graph: respondGraph() })
        const res = await hit(plain.webhook_token, { n: 1 })
        expect(res.status).toBe(200)
        expect(res.data).toMatchObject({ status: "success" })
        expect(res.data.run_id).toBeDefined()

        const none = await create({
          triggers: [{ type: "webhook", respond: "from_node" }],
          graph: { nodes: [{ id: "t", name: "Trigger", type: "trigger" }], connections: [] },
        })
        expect((await hit(none.webhook_token, {})).data).toMatchObject({ status: "success" })
      })

      it("returns an error when the run fails before it answers", async () => {
        const a = await create({
          triggers: [{ type: "webhook", respond: "from_node" }],
          graph: {
            nodes: [{ id: "t", name: "Trigger", type: "trigger" }, { id: "h", name: "Get", type: "http_request", parameters: { url: "http://127.0.0.1:1/nope" } }, { id: "r", name: "Respond", type: "respond_to_webhook" }],
            connections: [{ source: "t", target: "h" }, { source: "h", target: "r" }],
          },
        })
        const res = await hit(a.webhook_token, {})
        expect(res.status).toBe(500)
        expect(res.data).toMatchObject({ status: "failed" })
      })

      it("answers from a durable run too, even after a wait that has not finished (the answer comes first)", async () => {
        const graph = {
          nodes: [
            { id: "t", name: "Trigger", type: "trigger" },
            { id: "r", name: "Respond", type: "respond_to_webhook", parameters: { status: 202, body: "accepted" } },
            { id: "w", name: "Pause", type: "wait", parameters: { seconds: 600 } },
          ],
          connections: [{ source: "t", target: "r" }, { source: "r", target: "w" }],
        }
        const a = await create({ execution_mode: "durable", triggers: [{ type: "webhook", respond: "from_node" }], graph })
        const res = await hit(a.webhook_token, {})
        expect(res.status).toBe(202)
        expect(res.data).toBe("accepted")
        // the run goes on after answering: let it reach the wait, then finish it
        const deadline = Date.now() + 20_000
        for (;;) {
          const runs = (await api.get(`/admin/automations/${a.id}/runs`, adminHeaders)).data.runs
          if (runs[0]?.status === "waiting") break
          if (Date.now() > deadline) throw new Error("the run never reached its wait")
          await new Promise((r) => setTimeout(r, 200))
        }
        await resumeDueWaits(getContainer(), new Date(Date.now() + 2 * 3600_000))
        for (;;) {
          const runs = (await api.get(`/admin/automations/${a.id}/runs`, adminHeaders)).data.runs
          if (runs[0]?.status === "success") break
          if (Date.now() > deadline + 20_000) throw new Error("the run never finished")
          await new Promise((r) => setTimeout(r, 200))
        }
      })

      it("refuses a bad status when saving", async () => {
        const bad = await api.post("/admin/automations", { name: "Bad", graph: respondGraph({ status: 700 }) }, adminHeaders).catch((e) => e.response)
        expect(bad.status).toBe(400)
      })
    })
  },
})
