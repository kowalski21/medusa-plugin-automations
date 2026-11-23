import { medusaIntegrationTestRunner } from "@medusajs/test-utils"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { Modules } from "@medusajs/framework/utils"
import { adminHeaders, createAdminUser } from "../helpers/create-admin-user"

jest.setTimeout(120_000)
process.env.AUTOMATIONS_ENCRYPTION_KEY = "e".repeat(64)

const graphWith = (type: string, parameters: Record<string, unknown> = {}) => ({
  nodes: [{ id: "trigger", name: "Trigger", type: "trigger" }, { id: "file", name: "File", type, parameters }],
  connections: [{ source: "trigger", target: "file" }],
})
const form = (name: string, text: string, fields: Record<string, string> = {}, mime = "text/csv") => {
  const body = new FormData()
  body.append("file", new Blob([text], { type: mime }), name)
  for (const [key, value] of Object.entries(fields)) body.append(key, value)
  return body
}

medusaIntegrationTestRunner({
  env: { REDIS_URL: process.env.REDIS_URL },
  testSuite: ({ api, getContainer }) => {
    beforeEach(async () => { await createAdminUser(getContainer()) })

    const create = async (type: string, parameters: Record<string, unknown> = {}) =>
      (await api.post("/admin/automations", { name: `Upload ${type}`, trigger_type: "manual", is_active: false, execution_mode: "simple", graph: graphWith(type, parameters) }, adminHeaders)).data.automation
    const stored = (id: string) => (getContainer().resolve(Modules.FILE) as any).getAsBuffer(id)
    const upload = (automation: any, body: FormData) => api.post(`/admin/automations/${automation.id}/upload`, body, { headers: adminHeaders.headers })

    it("takes a CSV from a form, keeps it in the File Module and runs the automation with it", async () => {
      const automation = await create("uploaded_csv", { required_columns: ["sku"] })
      const { data } = await upload(automation, form("stock.csv", "sku,quantity\nA,3\nB,4\n", { note: "weekly" }))
      expect(data.file).toMatchObject({ filename: "stock.csv", mime_type: "text/csv", size_bytes: 21 })
      expect(data.run.status).toBe("success")
      const run = (await api.get(`/admin/automations/${automation.id}/runs/${data.run.id}`, adminHeaders)).data.run
      const node = run.node_runs.items.find((n: any) => n.node_id === "file")
      expect(node.output).toMatchObject({ count: 2, columns: ["sku", "quantity"], rows: [{ sku: "A", quantity: "3" }, { sku: "B", quantity: "4" }], fields: { note: "weekly" } })
      expect((await stored(data.file.id)).toString()).toBe("sku,quantity\nA,3\nB,4\n")
      expect(JSON.stringify(run.trigger)).toContain(data.file.id)
    })

    it("reads an Excel workbook sent as a form file, for a chosen sheet", async () => {
      const automation = await create("uploaded_csv", { sheet: "Prices", required_columns: ["sku", "amount"] })
      const body = new FormData()
      body.append("file", new Blob([readFileSync(join(__dirname, "../../src/nodes/__tests__/fixtures/stock.xlsx"))], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }), "stock.xlsx")
      const { data } = await upload(automation, body)
      expect(data.run.error ?? null).toBeNull()
      expect(data.run.status).toBe("success")
      const run = (await api.get(`/admin/automations/${automation.id}/runs/${data.run.id}`, adminHeaders)).data.run
      expect(run.node_runs.items.find((n: any) => n.node_id === "file").output).toMatchObject({ sheet: "Prices", sheets: ["Stock", "Prices", "Hidden"], rows: [{ sku: "A-1", amount: "19.99" }, { sku: "Z", amount: "46349" }] })
    })

    it("keeps the exact bytes: accented text in a CSV comes back unchanged", async () => {
      const automation = await create("uploaded_csv")
      const text = "sku,name\nA,Café ünïcode – 日本\n"
      const { data } = await upload(automation, form("names.csv", text))
      const run = (await api.get(`/admin/automations/${automation.id}/runs/${data.run.id}`, adminHeaders)).data.run
      expect(run.node_runs.items.find((n: any) => n.node_id === "file").output.rows).toEqual([{ sku: "A", name: "Café ünïcode – 日本" }])
      expect((await stored(data.file.id)).toString("utf8")).toBe(text)
    })

    it("deletes the file after the node read it when keep_file is off", async () => {
      const automation = await create("uploaded_csv", { keep_file: false })
      const { data } = await upload(automation, form("stock.csv", "sku\nA\n"))
      expect(data.run.status).toBe("success")
      await expect(stored(data.file.id)).rejects.toBeDefined()
    })

    it("fails the run on a CSV that lacks a column, and keeps the file", async () => {
      const automation = await create("uploaded_csv", { required_columns: ["price"], keep_file: false })
      const { data } = await upload(automation, form("stock.csv", "sku\nA\n"))
      expect(data.run.status).toBe("failed")
      expect(data.run.error).toContain('no "price" column')
      expect((await stored(data.file.id)).length).toBeGreaterThan(0)
    })

    it("hands any file to an Uploaded File node, text and all", async () => {
      const automation = await create("uploaded_file", { allowed_extensions: "json" })
      const { data } = await upload(automation, form("a.json", '{"a":1}', {}, "application/json"))
      const run = (await api.get(`/admin/automations/${automation.id}/runs/${data.run.id}`, adminHeaders)).data.run
      expect(run.node_runs.items.find((n: any) => n.node_id === "file").output).toMatchObject({ text: '{"a":1}', file: { filename: "a.json", kept: true } })
      const refused = (await upload(automation, form("a.exe", "MZ", {}, "application/octet-stream"))).data
      expect(refused.run.status).toBe("failed")
      expect(refused.run.error).toContain("not one of the allowed types")
    })

    it("refuses an automation with no receiving node, a request without a file, and a file that is too big", async () => {
      const plain = await create("log", { label: "x" })
      const noNode = await upload(plain, form("a.csv", "a\n1\n")).catch((e) => e.response)
      expect(noNode.status).toBe(400)
      expect(noNode.data.message).toContain("no Uploaded File or Uploaded CSV node")

      const receiver = await create("uploaded_csv")
      const noFile = await api.post(`/admin/automations/${receiver.id}/upload`, new FormData(), { headers: adminHeaders.headers }).catch((e) => e.response)
      expect(noFile.status).toBe(400)
      expect(noFile.data.message).toContain("multipart form data")

      const big = await upload(receiver, form("big.csv", "a\n" + "1\n".repeat(6 * 1024 * 1024))).catch((e) => e.response)
      expect(big.status).toBe(400)
      expect(big.data.message).toContain("larger than 10 MB")
    })

    it("is for signed-in admin users only", async () => {
      const automation = await create("uploaded_csv")
      const anonymous = await api.post(`/admin/automations/${automation.id}/upload`, form("a.csv", "a\n1\n")).catch((e) => e.response)
      expect(anonymous.status).toBe(401)
    })

    it("cannot be fed a stored file through the plain run endpoint's data by a webhook-like trigger", async () => {
      const automation = await create("uploaded_csv")
      const { data } = await upload(automation, form("a.csv", "a\n1\n"))
      const webhook = (await api.post("/admin/automations", { name: "Hook", trigger_type: "webhook", is_active: true, execution_mode: "simple", graph: graphWith("uploaded_csv") }, adminHeaders)).data.automation
      const trigger = webhook.triggers?.find((t: any) => t.type === "webhook")
      expect(trigger).toBeDefined()
      const call = await api.post(`/hooks/automations/${trigger.token ?? trigger.id}`, { file: { id: data.file.id, filename: "a.csv", mime_type: "text/csv", size_bytes: 4 } }).catch((e) => e.response)
      // whatever the hook answers, the file it names must not have been read into any run
      const runs = (await api.get(`/admin/automations/${webhook.id}/runs`, adminHeaders)).data.runs ?? []
      for (const run of runs) expect(JSON.stringify(run.node_runs)).not.toContain('"a":"1"')
      expect(call).toBeDefined()
    })
  },
})
