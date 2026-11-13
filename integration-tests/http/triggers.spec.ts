import { medusaIntegrationTestRunner } from "@medusajs/test-utils"
import { Modules } from "@medusajs/framework/utils"
import { AUTOMATION_MODULE } from "../../src/types"
import { fireDueCrons } from "../../src/scheduling"
import { adminHeaders, createAdminUser } from "../helpers/create-admin-user"

jest.setTimeout(240_000)

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
async function waitFor<T>(check: () => Promise<T | undefined>, timeout = 15_000): Promise<T> {
  const until = Date.now() + timeout
  for (;;) {
    const value = await check()
    if (value) return value
    if (Date.now() > until) throw new Error("timed out")
    await sleep(100)
  }
}

const graph = {
  nodes: [
    { id: "t", name: "Trigger", type: "trigger" },
    { id: "s", name: "Set", type: "set", parameters: { values: { seen: "={{ $json.total }}" } } },
  ],
  connections: [{ source: "t", target: "s" }],
}

medusaIntegrationTestRunner({
  env: { REDIS_URL: process.env.REDIS_URL },
  testSuite: ({ api, getContainer }) => {
    beforeEach(async () => {
      await createAdminUser(getContainer())
    })

    const service = () => getContainer().resolve(AUTOMATION_MODULE) as any
    const create = async (body: Record<string, unknown>) =>
      (await api.post("/admin/automations", { name: "Triggers", graph, ...body }, adminHeaders)).data.automation
    const update = async (id: string, body: Record<string, unknown>) =>
      (await api.post(`/admin/automations/${id}`, body, adminHeaders)).data.automation
    const runsOf = (id: string) => service().listAutomationRuns({ automation_id: id })
    const emit = (name: string, data: unknown) => getContainer().resolve(Modules.EVENT_BUS).emit({ name, data })

    describe("several triggers on one automation", () => {
      const triggers = [
        { type: "event", event: "order.placed" },
        { type: "cron", cron: "0 9 * * *", timezone: "UTC" },
        { type: "webhook" },
      ]

      it("keeps an event, a schedule and a webhook together, and mirrors the first into the columns", async () => {
        const a = await create({ triggers, is_active: true })
        expect(a.triggers.map((t: any) => t.type)).toEqual(["event", "cron", "webhook"])
        expect(a.triggers.every((t: any) => t.id)).toBe(true)
        expect(a).toMatchObject({ trigger_type: "event", trigger_event: "order.placed", trigger_cron: null })
        expect(a.triggers[1].next_run_at).toBeTruthy()
        expect(a.next_run_at).toBe(a.triggers[1].next_run_at)
      })

      it("rejects two webhooks, a bad schedule and a broken filter", async () => {
        for (const bad of [
          [{ type: "webhook" }, { type: "webhook" }],
          [{ type: "cron", cron: "nope" }],
          [{ type: "event", event: "e", filter: "{{ $json.a >" }],
        ]) {
          const res = await api.post("/admin/automations", { name: "x", triggers: bad }, adminHeaders).catch((e) => e.response)
          expect(res.status).toBe(400)
        }
      })

      it("starts from the webhook of a multi-trigger automation, and not from one without a webhook trigger", async () => {
        const a = await create({ triggers, is_active: true })
        const ok = await api.post(`/hooks/automations/${a.webhook_token}`, { total: 1 })
        expect(ok.data.status).toBe("success")
        const [run] = await runsOf(a.id)
        expect(run.trigger).toMatchObject({ type: "webhook", trigger_id: a.triggers[2].id })

        const only = await create({ trigger_type: "event", trigger_event: "x", is_active: true })
        const res = await api.post(`/hooks/automations/${only.webhook_token}`, {}).catch((e) => e.response)
        expect(res.status).toBe(404)
      })

      it("keeps the old single-trigger fields working, and a schedule that did not change keeps its time", async () => {
        const a = await create({ triggers, is_active: true })
        const before = a.triggers[1].next_run_at
        const b = await update(a.id, { name: "Renamed", graph })
        expect(b.triggers[1].next_run_at).toBe(before)

        const c = await update(a.id, { trigger_type: "cron", trigger_cron: "*/5 * * * *" })
        expect(c.triggers).toHaveLength(1)
        expect(c.triggers[0]).toMatchObject({ type: "cron", cron: "*/5 * * * *" })
        expect(c.next_run_at).toBe(c.triggers[0].next_run_at)
      })

      it("fires only the schedule that is due, and leaves the others' times alone", async () => {
        const a = await create({
          is_active: true,
          triggers: [
            { type: "cron", cron: "*/5 * * * *" },
            { type: "cron", cron: "0 0 1 1 *" },
          ],
        })
        const soon = new Date(a.triggers[0].next_run_at)

        expect(await fireDueCrons(getContainer(), new Date(soon.getTime() + 1000))).toBe(1)
        const after = await service().retrieveAutomation(a.id)
        expect(after.triggers[1].next_run_at).toBe(a.triggers[1].next_run_at)
        expect(new Date(after.triggers[0].next_run_at).getTime()).toBeGreaterThan(soon.getTime())
        expect(after.next_run_at.toISOString()).toBe(after.triggers[0].next_run_at)
        // the same tick does not fire twice
        expect(await fireDueCrons(getContainer(), new Date(soon.getTime() + 1000))).toBe(0)
      })

      it("starts one run per schedule that is due, each saying which trigger started it", async () => {
        const a = await create({
          is_active: true,
          triggers: [
            { type: "cron", cron: "*/5 * * * *" },
            { type: "cron", cron: "*/10 * * * *" },
          ],
        })
        const both = Math.max(...a.triggers.map((t: any) => new Date(t.next_run_at).getTime())) + 1000
        // every tenth minute is also a fifth one, so at the later of the two both are due
        expect(await fireDueCrons(getContainer(), new Date(both))).toBeGreaterThanOrEqual(1)
        const runs = await runsOf(a.id)
        const ids = new Set(runs.map((r: any) => r.trigger.trigger_id))
        expect(ids.size).toBe(runs.length)
        for (const id of ids) expect(a.triggers.map((t: any) => t.id)).toContain(id)
      })
    })

    describe("event filters", () => {
      it("starts only when the condition on the event data is true", async () => {
        const a = await create({
          is_active: true,
          triggers: [{ type: "event", event: "test.order", filter: "$json.total > 100" }],
        })

        await emit("test.order", { total: 50 })
        await emit("test.order", { total: 250 })
        await waitFor(async () => ((await runsOf(a.id)).length ? true : undefined))
        await sleep(1500)
        const runs = await runsOf(a.id)
        expect(runs).toHaveLength(1)
        expect(runs[0].trigger).toMatchObject({ type: "event", name: "test.order", data: { total: 250 } })
        expect(runs[0].trigger.trigger_id).toBe(a.triggers[0].id)
      })

      it("a filter that cannot be evaluated starts nothing", async () => {
        const a = await create({
          is_active: true,
          triggers: [{ type: "event", event: "test.broken", filter: "$('Nowhere').json.x" }],
        })
        await emit("test.broken", { total: 1 })
        await sleep(2000)
        expect(await runsOf(a.id)).toHaveLength(0)
      })

      it("starts once per event, on the first trigger that matches", async () => {
        const a = await create({
          is_active: true,
          triggers: [
            { type: "event", event: "test.multi", filter: "$json.total > 1000" },
            { type: "event", event: "test.multi", filter: "$json.total > 10" },
            { type: "event", event: "test.multi" },
          ],
        })
        await emit("test.multi", { total: 50 })
        await waitFor(async () => ((await runsOf(a.id)).length ? true : undefined))
        await sleep(1500)
        const runs = await runsOf(a.id)
        expect(runs).toHaveLength(1)
        expect(runs[0].trigger.trigger_id).toBe(a.triggers[1].id)
      })

      it("an automation can listen to different events at once", async () => {
        const a = await create({
          is_active: true,
          triggers: [{ type: "event", event: "test.one" }, { type: "event", event: "test.two" }],
        })
        await emit("test.one", { total: 1 })
        await emit("test.two", { total: 2 })
        await waitFor(async () => ((await runsOf(a.id)).length === 2 ? true : undefined))
      })
    })

    describe("the test webhook URL", () => {
      const webhook = { triggers: [{ type: "webhook" }] }
      const status = (id: string) => api.get(`/admin/automations/${id}/webhook-test`, adminHeaders).then((r) => r.data)
      const call = (token: string, body: unknown, query = "") =>
        api.post(`/hooks/automations-test/${token}${query}`, body).catch((e) => e.response)

      it("does nothing until it is listening, then captures one call and goes quiet", async () => {
        const a = await create(webhook) // inactive: testing does not need it active

        const early = await call(a.webhook_token, { n: 1 })
        expect(early.status).toBe(404)

        const started = (await api.post(`/admin/automations/${a.id}/webhook-test`, {}, adminHeaders)).data
        expect(started.listening).toBe(true)
        expect(new Date(started.expires_at).getTime()).toBeGreaterThan(Date.now())
        expect((await status(a.id)).listening).toBe(true)

        const hit = await call(a.webhook_token, { order: { id: "o1" } }, "?source=shop")
        expect(hit.status).toBe(200)
        expect(hit.data).toEqual({ captured: true })

        const after = await status(a.id)
        expect(after.listening).toBe(false)
        expect(after.captured.body).toEqual({ order: { id: "o1" } })
        expect(after.captured.query).toEqual({ source: "shop" })
        expect(after.captured.received_at).toBeTruthy()

        // one call only, and the capture was not run
        expect((await call(a.webhook_token, { n: 2 })).status).toBe(404)
        expect((await status(a.id)).captured.body).toEqual({ order: { id: "o1" } })
        expect(await runsOf(a.id)).toHaveLength(0)
      })

      it("listening again forgets the last capture, and it can be stopped", async () => {
        const a = await create(webhook)
        await api.post(`/admin/automations/${a.id}/webhook-test`, {}, adminHeaders)
        await call(a.webhook_token, { n: 1 })
        expect((await status(a.id)).captured).toBeTruthy()

        await api.post(`/admin/automations/${a.id}/webhook-test`, {}, adminHeaders)
        expect((await status(a.id)).captured).toBeNull()

        await api.delete(`/admin/automations/${a.id}/webhook-test`, adminHeaders)
        expect((await status(a.id)).listening).toBe(false)
        expect((await call(a.webhook_token, {})).status).toBe(404)
      })

      it("needs a webhook trigger, and a wrong token captures nothing", async () => {
        const plain = await create({ trigger_type: "manual" })
        const res = await api.post(`/admin/automations/${plain.id}/webhook-test`, {}, adminHeaders).catch((e) => e.response)
        expect(res.status).toBe(400)
        expect((await call("not-a-token", {})).status).toBe(404)
      })
    })
  },
})
