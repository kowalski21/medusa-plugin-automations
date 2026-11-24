import { medusaIntegrationTestRunner } from "@medusajs/test-utils"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { Modules } from "@medusajs/framework/utils"
import { readXlsx } from "../../src/nodes/builtin/xlsx-reader"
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
      expect(noNode.data.message).toContain("has no node that receives a file")

      const receiver = await create("uploaded_csv")
      const noFile = await api.post(`/admin/automations/${receiver.id}/upload`, new FormData(), { headers: adminHeaders.headers }).catch((e) => e.response)
      expect(noFile.status).toBe(400)
      expect(noFile.data.message).toContain("multipart form data")

      const big = await upload(receiver, form("big.csv", "a\n" + "1\n".repeat(6 * 1024 * 1024))).catch((e) => e.response)
      expect(big.status).toBe(400)
      expect(big.data.message).toContain("larger than 10 MB")
    })

    const createGraph = async (graph: any, mode = "simple") =>
      (await api.post("/admin/automations", { name: `Graph ${Math.random()}`, trigger_type: "manual", is_active: false, execution_mode: mode, graph }, adminHeaders)).data.automation
    const nodeOutput = async (automation: any, runId: string, nodeId: string) =>
      (await api.get(`/admin/automations/${automation.id}/runs/${runId}`, adminHeaders)).data.run.node_runs.items.find((n: any) => n.node_id === nodeId)?.output
    const many = (parts: { name: string; content: string | Buffer; type?: string }[]) => {
      const body = new FormData()
      for (const part of parts) body.append("file", new Blob([part.content], { type: part.type ?? "text/csv" }), part.name)
      return body
    }

    it("takes several files in one upload and lets a node pick each one by its position", async () => {
      const automation = await createGraph({
        nodes: [
          { id: "trigger", name: "Trigger", type: "trigger" },
          { id: "list", name: "List", type: "uploaded_files", parameters: { allowed_extensions: "csv" } },
          { id: "second", name: "Second", type: "uploaded_csv", parameters: { file: "={{ $trigger.data.files[1] }}" } },
        ],
        connections: [{ source: "trigger", target: "list" }, { source: "list", target: "second" }],
      })
      const { data } = await upload(automation, many([{ name: "a.csv", content: "sku\nA\n" }, { name: "b.csv", content: "sku\nB\n" }, { name: "c.csv", content: "sku\nC\n" }]))
      expect(data.files.map((f: any) => f.filename)).toEqual(["a.csv", "b.csv", "c.csv"])
      expect(data.file.filename).toBe("a.csv")
      expect(data.run.status).toBe("success")
      expect(await nodeOutput(automation, data.run.id, "list")).toMatchObject({ count: 3 })
      expect((await nodeOutput(automation, data.run.id, "second")).rows).toEqual([{ sku: "B" }])
      for (const file of data.files) expect((await stored(file.id)).length).toBeGreaterThan(0)
    })

    it("refuses eleven files and files that are too big together, storing nothing", async () => {
      const receiver = await create("uploaded_files")
      const eleven = await upload(receiver, many(Array.from({ length: 11 }, (_, i) => ({ name: `f${i}.csv`, content: "a\n1\n" })))).catch((e) => e.response)
      expect(eleven.status).toBe(400)
      expect(eleven.data.message).toContain("at most 10 files")
      const big = Buffer.alloc(9 * 1024 * 1024, 0x61)
      const together = await upload(receiver, many(Array.from({ length: 6 }, (_, i) => ({ name: `big${i}.csv`, content: big })))).catch((e) => e.response)
      expect(together.status).toBe(400)
      expect(together.data.message).toContain("50 MB together")
    })

    it("reads a real PDF sent as a form file, byte for byte", async () => {
      const automation = await create("uploaded_pdf", { max_pages: 3 })
      const pdf = readFileSync(join(__dirname, "../../src/nodes/__tests__/fixtures/invoice.pdf"))
      const { data } = await upload(automation, many([{ name: "invoice.pdf", content: pdf, type: "application/pdf" }]))
      expect(data.run.error ?? null).toBeNull()
      const output = await nodeOutput(automation, data.run.id, "file")
      expect(output).toMatchObject({ page_count: 4, truncated: true, has_text: true })
      expect(output.pages[0].text).toBe("Invoice 1042\nTotal: 48.40 USD")
      expect(Buffer.compare(await stored(data.file.id), pdf)).toBe(0)
    })

    it("makes a CSV and an Excel file from data, keeps them in the File Module and gives back their ids", async () => {
      const automation = await createGraph({
        nodes: [
          { id: "trigger", name: "Trigger", type: "trigger" },
          { id: "csv", name: "CSV", type: "convert_to_file", parameters: { format: "csv", items: "={{ $trigger.data.rows }}", columns: ["sku", "name", "qty"], filename: "orders" } },
          { id: "xlsx", name: "Excel", type: "convert_to_file", parameters: { format: "xlsx", items: "={{ $trigger.data.rows }}", columns: ["sku", "name", "qty"], filename: "orders", sheet_name: "Orders" } },
        ],
        connections: [{ source: "trigger", target: "csv" }, { source: "csv", target: "xlsx" }],
      })
      const rows = [{ sku: "A-1", name: "Café ünï – 日本", qty: 3 }, { sku: "B-2", name: "=SUM(A1)", qty: 4.5 }]
      const run = (await api.post(`/admin/automations/${automation.id}/run`, { data: { rows } }, adminHeaders)).data.run
      expect(run.status).toBe("success")
      const csv = await nodeOutput(automation, run.id, "csv")
      expect((await stored(csv.file.id)).toString("utf8")).toBe("sku,name,qty\r\nA-1,Café ünï – 日本,3\r\nB-2,'=SUM(A1),4.5\r\n")
      const xlsx = await nodeOutput(automation, run.id, "xlsx")
      expect(xlsx.file.filename).toBe("orders.xlsx")
      const book = await readXlsx(await stored(xlsx.file.id))
      expect(book.sheet).toBe("Orders")
      expect(book.rows).toEqual([["sku", "name", "qty"], ["A-1", "Café ünï – 日本", "3"], ["B-2", "=SUM(A1)", "4.5"]])
    })

    it("tries a node on its own with a chosen file, using the form's unsaved settings, and leaves no file behind", async () => {
      const automation = await create("uploaded_csv")
      const trial = (parts: any[], fields: Record<string, string> = {}) => {
        const body = many(parts)
        for (const [key, value] of Object.entries(fields)) body.append(key, value)
        return api.post(`/admin/automations/${automation.id}/nodes/file/upload`, body, { headers: adminHeaders.headers })
      }
      const { data } = await trial([{ name: "a.csv", content: "sku;qty\nA;3\n" }], { parameters: JSON.stringify({ delimiter: ";", required_columns: ["sku"] }) })
      expect(data.node_run.status).toBe("success")
      expect(data.node_run.output).toMatchObject({ rows: [{ sku: "A", qty: "3" }], count: 1 })
      expect(data.files).toHaveLength(1)
      await expect(stored(data.files[0].id)).rejects.toBeDefined()
      // a refusal comes back as the node's failure, and the file is gone too
      const bad = (await trial([{ name: "a.csv", content: "sku\nA\n" }], { parameters: JSON.stringify({ required_columns: ["price"] }) })).data
      expect(bad.node_run.status).toBe("failed")
      expect(bad.node_run.error).toContain('no "price" column')
      await expect(stored(bad.files[0].id)).rejects.toBeDefined()
      // nothing was recorded
      expect((await api.get(`/admin/automations/${automation.id}/runs`, adminHeaders)).data.runs ?? []).toHaveLength(0)
    })

    it("only lets a node that receives files be tried with files, and needs a file", async () => {
      const plain = await create("log", { label: "x" })
      const refused = await api.post(`/admin/automations/${plain.id}/nodes/file/upload`, many([{ name: "a.csv", content: "a\n1\n" }]), { headers: adminHeaders.headers }).catch((e) => e.response)
      expect(refused.status).toBe(400)
      expect(refused.data.message).toContain("Only a node that receives files")
      const receiver = await create("uploaded_csv")
      const none = await api.post(`/admin/automations/${receiver.id}/nodes/file/upload`, new FormData(), { headers: adminHeaders.headers }).catch((e) => e.response)
      expect(none.status).toBe(400)
      expect(none.data.message).toContain("Choose at least one file")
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
