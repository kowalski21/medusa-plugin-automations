import { medusaIntegrationTestRunner } from "@medusajs/test-utils"
import { AUTOMATION_MODULE } from "../../src/types"
import { adminHeaders, createAdminUser } from "../helpers/create-admin-user"

jest.setTimeout(240_000)
process.env.AUTOMATIONS_ENCRYPTION_KEY = "d".repeat(64)

const SECRET = "sk_live_SUPERSECRET42"
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
async function waitFor<T>(check: () => Promise<T | undefined>, ms = 20_000): Promise<T> {
  const deadline = Date.now() + ms
  for (;;) {
    const value = await check()
    if (value !== undefined) return value
    if (Date.now() > deadline) throw new Error("Timed out waiting for the condition")
    await sleep(200)
  }
}

const graphUsing = (name: string) => ({
  nodes: [
    { id: "t", name: "Trigger", type: "trigger" },
    // the expression gets the real value (its length proves it); the run log must not show it
    { id: "s", name: "Use", type: "set", parameters: { values: { leak: `={{ $credentials["${name}"].token }}`, length: `={{ $credentials["${name}"].token.length }}` } } },
  ],
  connections: [{ source: "t", target: "s" }],
})

medusaIntegrationTestRunner({
  env: { REDIS_URL: process.env.REDIS_URL },
  testSuite: ({ api, getContainer }) => {
    const add = (body: Record<string, unknown> = {}) =>
      api.post("/admin/automation-credentials", { name: "Stripe", type: "bearer", values: { token: SECRET }, allowed_hosts: ["api.stripe.com"], ...body }, adminHeaders)
    const fail = (p: Promise<any>) => p.then(() => { throw new Error("expected an error") }, (e) => e.response)

    beforeEach(async () => {
      await createAdminUser(getContainer())
    })

    describe("credentials", () => {
      it("never returns a secret and stores only ciphertext", async () => {
        const created = await add()
        expect(created.status).toBe(201)
        expect(JSON.stringify(created.data)).not.toContain(SECRET)
        expect(created.data.credential.fields).toEqual([{ name: "token", secret: true }])

        const list = await api.get("/admin/automation-credentials", adminHeaders)
        expect(JSON.stringify(list.data)).not.toContain(SECRET)
        expect(list.data.encryption_ready).toBe(true)

        const service: any = getContainer().resolve(AUTOMATION_MODULE)
        const [row] = await service.listAutomationCredentials({ name: "Stripe" })
        expect(row.data).not.toContain(SECRET)
        expect(row.data.startsWith("v1:")).toBe(true)
      })

      it("validates, and keeps names unique", async () => {
        expect((await fail(add({ values: {} }))).status).toBe(400)
        expect((await fail(add({ name: "bad/name" }))).status).toBe(400)
        expect((await fail(add({ allowed_hosts: ["https://x.com/path"] }))).status).toBe(400)
        await add()
        expect((await fail(add())).status).toBe(422)
      })

      it("edits without needing the secret, and changes it when sent", async () => {
        const id = (await add()).data.credential.id
        const renamed = await api.post(`/admin/automation-credentials/${id}`, { name: "Stripe live", allowed_hosts: ["API.stripe.com"] }, adminHeaders)
        expect(renamed.data.credential.name).toBe("Stripe live")
        expect(renamed.data.credential.allowed_hosts).toEqual(["api.stripe.com"])
        expect(renamed.data.credential.fields).toEqual([{ name: "token", secret: true }])

        await api.post(`/admin/automation-credentials/${id}`, { values: { token: "new_token_value" } }, adminHeaders)
        const service: any = getContainer().resolve(AUTOMATION_MODULE)
        const { decryptValues } = await import("../../src/credentials")
        const [row] = await service.listAutomationCredentials({ id })
        expect(decryptValues(row.data)).toEqual({ token: "new_token_value" })
        // an empty value keeps it
        await api.post(`/admin/automation-credentials/${id}`, { values: { token: "" } }, adminHeaders)
        expect(decryptValues((await service.listAutomationCredentials({ id }))[0].data)).toEqual({ token: "new_token_value" })
      })

      it("hides the secret in the run log in both modes, while the node gets the real value", async () => {
        await add()
        for (const mode of ["simple", "durable"]) {
          const a = (await api.post("/admin/automations", { name: `Uses ${mode}`, execution_mode: mode, is_active: true, graph: graphUsing("Stripe") }, adminHeaders)).data.automation
          const started = (await api.post(`/admin/automations/${a.id}/run`, { data: {} }, adminHeaders)).data.run
          const run = await waitFor(async () => {
            const r = (await api.get(`/admin/automations/${a.id}/runs/${started.id}`, adminHeaders)).data.run
            return r.status === "running" ? undefined : r
          })
          expect(run.status).toBe("success")
          const text = JSON.stringify(run)
          expect(text).not.toContain(SECRET)
          const output = run.node_runs.items.find((n: any) => n.node_id === "s").output
          expect(output.leak).toBe("[credential]")
          expect(output.length).toBe(SECRET.length)
        }
      })

      it("fails the node clearly when the credential is missing, and an export holds only the name", async () => {
        const a = (await api.post("/admin/automations", { name: "Missing", is_active: true, graph: graphUsing("Nope") }, adminHeaders)).data.automation
        const started = (await api.post(`/admin/automations/${a.id}/run`, { data: {} }, adminHeaders)).data.run
        const run = await waitFor(async () => {
          const r = (await api.get(`/admin/automations/${a.id}/runs/${started.id}`, adminHeaders)).data.run
          return r.status === "running" ? undefined : r
        })
        expect(run.status).toBe("failed")
        expect(run.error).toContain('Credential "Nope" does not exist')

        await add()
        const used = (await api.post("/admin/automations", { name: "Exported", graph: graphUsing("Stripe") }, adminHeaders)).data.automation
        // exports and versions are built from this graph
        const stored = (await api.get(`/admin/automations/${used.id}`, adminHeaders)).data
        expect(JSON.stringify(stored)).not.toContain(SECRET)
        expect(JSON.stringify(stored)).toContain("$credentials")
      })

      it("shows where a credential is used and refuses to delete it unless forced", async () => {
        const id = (await add()).data.credential.id
        const a = (await api.post("/admin/automations", { name: "Uses Stripe", graph: graphUsing("Stripe") }, adminHeaders)).data.automation
        const row = (await api.get("/admin/automation-credentials", adminHeaders)).data.credentials[0]
        expect(row.used_by).toEqual([{ id: a.id, name: "Uses Stripe" }])

        expect((await fail(api.post(`/admin/automation-credentials/${id}`, { name: "Renamed" }, adminHeaders))).status).toBe(400)
        expect((await fail(api.delete(`/admin/automation-credentials/${id}`, adminHeaders))).status).toBe(400)
        const gone = await api.delete(`/admin/automation-credentials/${id}?force=true`, adminHeaders)
        expect(gone.data.deleted).toBe(true)
        expect((await api.get("/admin/automation-credentials", adminHeaders)).data.credentials).toEqual([])
      })
    })
  },
})
