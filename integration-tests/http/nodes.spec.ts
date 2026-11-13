import { medusaIntegrationTestRunner } from "@medusajs/test-utils"
import { Modules } from "@medusajs/framework/utils"
import { AUTOMATION_MODULE } from "../../src/types"
import { adminHeaders, createAdminUser } from "../helpers/create-admin-user"

jest.setTimeout(240_000)

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

async function waitFor<T>(check: () => Promise<T | undefined>, ms = 20_000) {
  const deadline = Date.now() + ms
  for (;;) {
    const value = await check()
    if (value !== undefined) return value
    if (Date.now() > deadline) throw new Error("Timed out waiting for the condition")
    await sleep(200)
  }
}

const trigger = { id: "t", name: "Trigger", type: "trigger" }

medusaIntegrationTestRunner({
  env: { REDIS_URL: process.env.REDIS_URL },
  testSuite: ({ api, getContainer }) => {
    beforeEach(async () => {
      await createAdminUser(getContainer())
    })

    const create = async (body: Record<string, unknown>) =>
      (await api.post("/admin/automations", { name: "Nodes", ...body }, adminHeaders)).data.automation

    const run = async (id: string, data: unknown = {}) =>
      (await api.post(`/admin/automations/${id}/run`, { data }, adminHeaders)).data.run

    const customers = () => getContainer().resolve(Modules.CUSTOMER) as any

    describe("query, metadata, event, switch and stop nodes", () => {
      it("queries real records", async () => {
        await customers().createCustomers([
          { email: "ada@example.test", first_name: "Ada" },
          { email: "grace@example.test", first_name: "Grace" },
        ])
        const automation = await create({
          graph: {
            nodes: [
              trigger,
              {
                id: "q",
                name: "Find",
                type: "query",
                parameters: { entity: "customer", fields: ["id", "email"], filters: { email: "={{ $json.email }}" } },
              },
            ],
            connections: [{ source: "t", target: "q" }],
          },
        })
        const finished = await run(automation.id, { email: "grace@example.test" })
        expect(finished.status).toBe("success")
        const output = finished.node_runs.items[1].output
        expect(output.count).toBe(1)
        expect(output.data).toEqual([{ id: expect.any(String), email: "grace@example.test" }])
      })

      it("gets and sets metadata, merging keys and removing null ones", async () => {
        const [customer] = await customers().createCustomers([
          { email: "meta@example.test", metadata: { tier: "silver", keep: "yes" } },
        ])
        const automation = await create({
          graph: {
            nodes: [
              trigger,
              {
                id: "set",
                name: "Tag",
                type: "metadata",
                parameters: {
                  operation: "set",
                  entity: "customer",
                  id: "={{ $json.id }}",
                  values: { tier: "gold", vip: true, keep: null },
                },
              },
              { id: "get", name: "Read", type: "metadata", parameters: { operation: "get", entity: "customer", id: "={{ $json.id }}" } },
            ],
            connections: [{ source: "t", target: "set" }, { source: "set", target: "get" }],
          },
        })
        const finished = await run(automation.id, { id: customer.id })
        expect(finished.status).toBe("success")
        expect(finished.node_runs.items[1].output.metadata).toEqual({ tier: "gold", vip: true })
        expect(finished.node_runs.items[2].output.metadata).toEqual({ tier: "gold", vip: true })

        const stored = await customers().retrieveCustomer(customer.id)
        expect(stored.metadata).toEqual({ tier: "gold", vip: true })
      })

      it("sets metadata on products and orders too", async () => {
        const product = await (getContainer().resolve(Modules.PRODUCT) as any).createProducts({ title: "Meta product", metadata: { a: 1 } })
        const order = await (getContainer().resolve(Modules.ORDER) as any).createOrders({ currency_code: "usd", email: "o@example.test", metadata: { b: 1 } })

        const setting = (entity: string, id: string) => ({
          graph: {
            nodes: [trigger, { id: "m", name: "Tag", type: "metadata", parameters: { operation: "set", entity, id, values: { flagged: true } } }],
            connections: [{ source: "t", target: "m" }],
          },
        })
        const onProduct = await run((await create(setting("product", product.id))).id)
        const onOrder = await run((await create(setting("order", order.id))).id)

        expect(onProduct.error).toBeNull()
        expect(onProduct.node_runs.items[1].output.metadata).toEqual({ a: 1, flagged: true })
        expect(onOrder.error).toBeNull()
        expect(onOrder.node_runs.items[1].output.metadata).toEqual({ b: 1, flagged: true })
        expect((await (getContainer().resolve(Modules.PRODUCT) as any).retrieveProduct(product.id)).metadata).toEqual({ a: 1, flagged: true })
        expect((await (getContainer().resolve(Modules.ORDER) as any).retrieveOrder(order.id)).metadata).toEqual({ b: 1, flagged: true })
      })

      it("fails on a record that does not exist", async () => {
        const automation = await create({
          graph: {
            nodes: [trigger, { id: "g", name: "Read", type: "metadata", parameters: { operation: "get", entity: "customer", id: "cus_missing" } }],
            connections: [{ source: "t", target: "g" }],
          },
        })
        const finished = await run(automation.id)
        expect(finished.status).toBe("failed")
        expect(finished.error).toContain('customer "cus_missing" was not found')
      })

      it("puts metadata back when a later step fails (durable)", async () => {
        const [customer] = await customers().createCustomers([{ email: "undo@example.test", metadata: { tier: "silver" } }])
        const automation = await create({
          execution_mode: "durable",
          is_active: true,
          graph: {
            nodes: [
              trigger,
              { id: "set", name: "Tag", type: "metadata", parameters: { operation: "set", entity: "customer", id: customer.id, values: { tier: "gold", extra: 1 } } },
              { id: "stop", name: "Give up", type: "stop", parameters: { fail: true, message: "changed my mind" } },
            ],
            connections: [{ source: "t", target: "set" }, { source: "set", target: "stop" }],
          },
        })
        const started = await run(automation.id)
        const failed = await waitFor(async () => {
          const runs = (await api.get(`/admin/automations/${automation.id}/runs`, adminHeaders)).data.runs
          const current = runs.find((r: any) => r.id === started.id)
          return current?.status === "failed" ? current : undefined
        })
        expect(failed.error).toContain("changed my mind")

        const stored = await waitFor(async () => {
          const c = await customers().retrieveCustomer(customer.id)
          return c.metadata?.tier === "silver" ? c : undefined
        })
        expect(stored.metadata).toEqual({ tier: "silver" })
      })

      it("emits an event another automation starts on", async () => {
        const listener = await create({
          trigger_type: "event",
          trigger_event: "test.chained",
          is_active: true,
          graph: {
            nodes: [trigger, { id: "s", name: "Got", type: "set", parameters: { values: { got: "={{ $json.value }}" } } }],
            connections: [{ source: "t", target: "s" }],
          },
        })
        const emitter = await create({
          graph: {
            nodes: [trigger, { id: "e", name: "Emit", type: "emit_event", parameters: { name: "test.chained", data: { value: 7 } } }],
            connections: [{ source: "t", target: "e" }],
          },
        })
        const finished = await run(emitter.id)
        expect(finished.status).toBe("success")

        const service: any = getContainer().resolve(AUTOMATION_MODULE)
        const triggered = await waitFor(async () => {
          const [found] = await service.listAutomationRuns({ automation_id: listener.id })
          return found?.status === "success" ? found : undefined
        })
        expect(triggered.node_runs.items[1].output).toEqual({ got: 7 })
      })

      it("branches on a switch in both modes", async () => {
        const graph = {
          nodes: [
            trigger,
            { id: "sw", name: "Region", type: "switch", parameters: { value: "={{ $json.country }}", cases: [{ name: "eu", equals: "DE" }, { name: "us", equals: "US" }] } },
            { id: "eu", name: "EU", type: "set", parameters: { values: { went: "eu" } } },
            { id: "us", name: "US", type: "set", parameters: { values: { went: "us" } } },
            { id: "other", name: "Other", type: "set", parameters: { values: { went: "other" } } },
          ],
          connections: [
            { source: "t", target: "sw" },
            { source: "sw", target: "eu", output: "eu" },
            { source: "sw", target: "us", output: "us" },
            { source: "sw", target: "other", output: "default" },
          ],
        }
        const simple = await create({ graph })
        const durable = await create({ graph, execution_mode: "durable", is_active: true })

        const went = (r: any) => r.node_runs.items.filter((n: any) => n.node_type === "set" && n.status === "success").map((n: any) => n.output.went)

        expect(went(await run(simple.id, { country: "DE" }))).toEqual(["eu"])
        expect(went(await run(simple.id, { country: "FR" }))).toEqual(["other"])

        const started = await run(durable.id, { country: "US" })
        const finished = await waitFor(async () => {
          const runs = (await api.get(`/admin/automations/${durable.id}/runs`, adminHeaders)).data.runs
          const current = runs.find((r: any) => r.id === started.id)
          return current?.status === "success" ? current : undefined
        })
        expect(went(finished)).toEqual(["us"])
      })

      it("refuses to save a switch wire from a case that does not exist", async () => {
        await expect(
          api.post(
            "/admin/automations",
            {
              name: "Bad switch",
              graph: {
                nodes: [trigger, { id: "sw", name: "S", type: "switch", parameters: { value: 1, cases: [{ name: "a", equals: 1 }] } }, { id: "x", name: "X", type: "set", parameters: { values: {} } }],
                connections: [{ source: "t", target: "sw" }, { source: "sw", target: "x", output: "b" }],
              },
            },
            adminHeaders
          )
        ).rejects.toMatchObject({ response: { status: 400 } })
      })
    })
  },
})
