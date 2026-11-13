import os from "node:os"
import path from "node:path"
import { medusaIntegrationTestRunner } from "@medusajs/test-utils"
import { Modules } from "@medusajs/framework/utils"
import { registerNode } from "../../src/nodes"
import { clearOverrides, loadCatalog, refreshOverrides, resetCatalogCache } from "../../src/discovery"
import { AUTOMATION_MODULE } from "../../src/types"
import { adminHeaders, createAdminUser } from "../helpers/create-admin-user"

jest.setTimeout(240_000)

registerNode({
  type: "disc_fail",
  label: "Fail",
  execute: () => {
    throw new Error("boom")
  },
})

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

async function waitFor<T>(check: () => Promise<T | undefined>, ms = 20_000) {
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

medusaIntegrationTestRunner({
  env: { REDIS_URL: process.env.REDIS_URL },
  testSuite: ({ api, getContainer }) => {
    beforeAll(async () => {
      resetCatalogCache()
      // this directory stands in for the Medusa app: it has core-flows
      // installed and its own src/workflows
      await loadCatalog({
        projectRoot: path.resolve(__dirname, "../.."),
        manifestPath: path.join(os.tmpdir(), `automations-workflows-${process.pid}.json`),
      })
    })

    beforeEach(async () => {
      // the database is reset between tests, the in-memory copy is not
      clearOverrides()
      await createAdminUser(getContainer())
    })

    describe("workflow discovery", () => {
      it("lists registered workflows and hides the plugin's own", async () => {
        const res = await api.get("/admin/automation-workflows?q=create-customers", adminHeaders)
        const ids = res.data.workflows.map((w: any) => w.id)
        expect(ids).toContain("create-customers")

        const all = await api.get("/admin/automation-workflows", adminHeaders)
        expect(all.data.count).toBeGreaterThan(200)
        const allIds = all.data.workflows.map((w: any) => w.id)
        expect(allIds).not.toContain("run-automation")
        expect(allIds.some((id: string) => id.startsWith("automation-"))).toBe(false)
        expect(allIds.some((id: string) => id.startsWith("job-"))).toBe(false)
      })

      it("describes a workflow's input, output, steps and rollback", async () => {
        const res = await api.get("/admin/automation-workflows/create-customers", adminHeaders)
        const workflow = res.data.workflow

        expect(workflow).toMatchObject({
          id: "create-customers",
          source: "core",
          category: "customer",
          typed: true,
          can_rollback: true,
          hooks: ["customersCreated"],
        })
        expect(workflow.summary).toContain("Create one or more customers")
        // the first step is listed too, and the ones that can be undone are marked
        expect(workflow.steps[0].name).toBe("create-customers")
        expect(workflow.steps.some((step: any) => step.compensable)).toBe(true)

        // the input refers to a named type; the definitions come along
        const input = workflow.definitions[workflow.input.$ref.replace("#/definitions/", "")]
        expect(input.properties.customersData.type).toBe("array")
        expect(input.required).toContain("customersData")
        const customer = workflow.definitions.CreateCustomerDTO
        expect(customer.properties.email.description).toBeTruthy()
      })

      it("returns 404 for an unknown workflow", async () => {
        const res = await api
          .get("/admin/automation-workflows/nope", adminHeaders)
          .catch((e: any) => e.response)
        expect(res.status).toBe(404)
      })

      it("reads app workflows from source, taking the id from createWorkflow", async () => {
        const manifest: any = await loadCatalog({
          projectRoot: path.resolve(__dirname, "../.."),
          manifestPath: path.join(os.tmpdir(), `automations-workflows-${process.pid}.json`),
        })
        expect(manifest.workflows["run-automation"]).toMatchObject({
          source: "app",
          export_name: "runAutomationWorkflow",
        })
      })
    })

    describe("workflow nodes", () => {
      const trigger = { id: "t", name: "Trigger", type: "trigger" }
      const body = (nodes: any[], connections: any[], extra: object = {}) => ({
        name: "Workflow node",
        execution_mode: "durable",
        graph: { nodes: [trigger, ...nodes], connections },
        ...extra,
      })
      const post = (data: object) =>
        api.post("/admin/automations", data, adminHeaders).catch((e: any) => e.response)

      it("turns every registered workflow into a node type", async () => {
        const res = await api.get("/admin/automation-workflows/create-customers", adminHeaders)
        expect(res.data.workflow.node_type).toBe("workflow:create-customers")
      })

      it("rejects parameters that do not fit the workflow's input", async () => {
        const missing = await post(
          body(
            [{ id: "c", name: "Create", type: "workflow:create-customers", parameters: {} }],
            [{ source: "t", target: "c" }]
          )
        )
        expect(missing.status).toBe(400)
        expect(JSON.stringify(missing.data)).toContain("parameters.customersData: is required")

        const wrong = await post(
          body(
            [
              {
                id: "c",
                name: "Create",
                type: "workflow:create-customers",
                parameters: { customersData: [{ email: 12, nme: "x" }] },
              },
            ],
            [{ source: "t", target: "c" }]
          )
        )
        expect(wrong.status).toBe(400)
        const message = JSON.stringify(wrong.data)
        expect(message).toContain("customersData[0].email: expected null or string")
        expect(message).toContain("customersData[0].nme: is not a known field")
      })

      it("rejects a workflow that is not registered", async () => {
        const res = await post(
          body(
            [{ id: "c", name: "Nope", type: "workflow:does-not-exist" }],
            [{ source: "t", target: "c" }]
          )
        )
        expect(res.status).toBe(400)
        expect(res.data.message).toContain('unknown type "workflow:does-not-exist"')
      })

      it("runs the workflow with expressions resolved, and undoes it when a later node fails", async () => {
        const created = await post(
          body(
            [
              {
                id: "c",
                name: "Create",
                type: "workflow:create-customers",
                parameters: { customersData: [{ email: "={{ $json.email }}", first_name: "Ada" }] },
              },
              { id: "x", name: "Explode", type: "disc_fail" },
            ],
            [
              { source: "t", target: "c" },
              { source: "c", target: "x" },
            ],
            { is_active: true }
          )
        )
        expect(created.status).toBe(201)
        const automationId = created.data.automation.id

        const started = await api.post(
          `/admin/automations/${automationId}/run`,
          { data: { email: "node@example.com" } },
          adminHeaders
        )
        const runId = started.data.run.id

        const failed = await waitFor(async () => {
          const runs = await api.get(`/admin/automations/${automationId}/runs`, adminHeaders)
          const current = runs.data.runs.find((r: any) => r.id === runId)
          return current?.status === "failed" ? current : undefined
        })

        const create = failed.node_runs.items.find((n: any) => n.node_id === "c")
        expect(create.status).toBe("success")
        expect(create.output[0]).toMatchObject({ email: "node@example.com", first_name: "Ada" })

        const customers: any = getContainer().resolve(Modules.CUSTOMER)
        await waitFor(async () => {
          const found = await customers.listCustomers({ id: create.output[0].id })
          return found.length === 0 ? true : undefined
        })
      })
    })

    describe("workflow overrides", () => {
      const url = "/admin/automation-workflows/create-customers"
      const post = (body: object) =>
        api.post(url, body, adminHeaders).catch((e: any) => e.response)
      const save = (customersData: object[]) =>
        api
          .post(
            "/admin/automations",
            {
              name: "Uses create-customers",
              execution_mode: "durable",
              graph: {
                nodes: [
                  { id: "t", name: "Trigger", type: "trigger" },
                  {
                    id: "c",
                    name: "Create",
                    type: "workflow:create-customers",
                    parameters: { customersData },
                  },
                ],
                connections: [{ source: "t", target: "c" }],
              },
            },
            adminHeaders
          )
          .catch((e: any) => e.response)

      // the discovered schema, with a stricter customer
      const strictInput = {
        type: "object",
        properties: {
          customersData: {
            type: "array",
            items: {
              type: "object",
              properties: { email: { type: "string" }, first_name: { type: "string" } },
              required: ["email"],
            },
          },
        },
        required: ["customersData"],
      }

      it("renames, recategorises and hides a workflow, and resets it", async () => {
        const res = await post({ label: "Add customers", category: "crm", hidden: true })
        expect(res.status).toBe(200)
        expect(res.data.workflow).toMatchObject({
          label: "Add customers",
          category: "crm",
          hidden: true,
          customized: true,
        })

        const palette = await api.get("/admin/automation-workflows?q=create-customers", adminHeaders)
        expect(palette.data.workflows.map((w: any) => w.id)).not.toContain("create-customers")
        const all = await api.get(
          "/admin/automation-workflows?q=create-customers&include_hidden=true",
          adminHeaders
        )
        expect(all.data.workflows.map((w: any) => w.id)).toContain("create-customers")

        // hiding is not blocking: a saved automation can still use it
        expect((await save([{ email: "a@b.co" }])).status).toBe(201)

        const reset = await api.delete(url, adminHeaders)
        expect(reset.data.workflow).toMatchObject({
          label: "Create customers",
          category: "customer",
          hidden: false,
          customized: false,
        })
      })

      it("checks automations against an edited input schema, and goes back on reset", async () => {
        // discovery allows a customer without an email
        expect((await save([{ first_name: "Ada" }])).status).toBe(201)

        const edited = await post({ input: strictInput })
        expect(edited.status).toBe(200)
        expect(edited.data.workflow.input).toEqual(strictInput)
        // what was discovered is still there to start from
        expect(edited.data.workflow.discovered.input).toBeTruthy()
        expect(edited.data.workflow.override.input).toEqual(strictInput)

        const rejected = await save([{ first_name: "Ada" }])
        expect(rejected.status).toBe(400)
        expect(rejected.data.message).toContain("parameters.customersData[0].email: is required")
        expect((await save([{ email: "ada@example.com" }])).status).toBe(201)

        await api.delete(url, adminHeaders)
        expect((await save([{ first_name: "Ada" }])).status).toBe(201)
      })

      it("keeps the edit when the cache is rebuilt from the database", async () => {
        await post({ input: strictInput, label: "Strict" })
        clearOverrides()
        await refreshOverrides(getContainer().resolve(AUTOMATION_MODULE))

        const res = await api.get(url, adminHeaders)
        expect(res.data.workflow.label).toBe("Strict")
        expect(res.data.workflow.input).toEqual(strictInput)
      })

      it("keeps fields that were not sent, and clears one set to null", async () => {
        await post({ label: "One", category: "crm" })
        const second = await post({ description: "Adds people" })
        expect(second.data.workflow).toMatchObject({ label: "One", category: "crm", description: "Adds people" })

        const cleared = await post({ label: null })
        expect(cleared.data.workflow.label).toBe("Create customers")
        expect(cleared.data.workflow.category).toBe("crm")
      })

      it("rejects a schema that is not valid, naming the problem", async () => {
        const typo = await post({ input: { type: "object", propertes: {} } })
        expect(typo.status).toBe(400)
        expect(typo.data.message).toContain('input: unknown keyword "propertes"')

        const ref = await post({ input: { properties: { a: { $ref: "#/definitions/Nope" } } } })
        expect(ref.status).toBe(400)
        expect(ref.data.message).toContain("does not exist in definitions")

        // nothing was saved
        const res = await api.get(url, adminHeaders)
        expect(res.data.workflow.customized).toBe(false)
      })

      it("accepts its own definitions, and unknown fields in the body are refused", async () => {
        const ok = await post({
          input: {
            type: "object",
            properties: { customersData: { type: "array", items: { $ref: "#/definitions/Person" } } },
            required: ["customersData"],
          },
          definitions: {
            Person: { type: "object", properties: { email: { type: "string" } }, required: ["email"] },
          },
        })
        expect(ok.status).toBe(200)
        expect(ok.data.workflow.definitions.Person).toBeTruthy()
        expect((await save([{}])).status).toBe(400)

        const unknown = await post({ labell: "x" })
        expect(unknown.status).toBe(400)
      })

      it("returns 404 for a workflow that is not registered", async () => {
        const res = await api
          .post("/admin/automation-workflows/nope", { label: "x" }, adminHeaders)
          .catch((e: any) => e.response)
        expect(res.status).toBe(404)
      })
    })
  },
})
