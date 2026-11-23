import "../index"
import { cleanFilename } from "../../uploads"
import { getNode } from "../registry"

/** A File Module that keeps files in memory. */
function files(initial: Record<string, string> = {}) {
  const stored = new Map(Object.entries(initial).map(([id, text]) => [id, Buffer.from(text)]))
  const container = { resolve: () => ({ getAsBuffer: async (id: string) => { if (!stored.has(id)) throw new Error("not found"); return stored.get(id)! }, deleteFiles: async (ids: string[]) => ids.forEach((id) => stored.delete(id)) }) } as any
  return Object.assign(container, { stored })
}
const file = (name: string, over: Record<string, unknown> = {}) => ({ id: "file_1", filename: name, mime_type: "text/csv", size_bytes: 20, ...over })
const run = (type: string, container: any, parameters: Record<string, unknown>, data: unknown, triggerType = "manual") =>
  getNode(type)!.execute({ parameters, input: data, trigger: { type: triggerType, data } as any, automation: { id: "a", name: "A" }, container } as any) as Promise<any>

describe("uploaded_csv", () => {
  const csv = "sku,quantity\nA,3\nB,4\n"
  it("turns the uploaded file into rows, columns and text, and keeps the file", async () => {
    const container = files({ file_1: csv })
    const { output } = await run("uploaded_csv", container, {}, { file: file("stock.csv"), fields: { note: "weekly" } })
    expect(output).toMatchObject({ rows: [{ sku: "A", quantity: "3" }, { sku: "B", quantity: "4" }], count: 2, columns: ["sku", "quantity"], text: csv, fields: { note: "weekly" } })
    expect(output.file).toMatchObject({ id: "file_1", filename: "stock.csv", kept: true })
    expect(container.stored.has("file_1")).toBe(true)
  })

  it("deletes the file once read when told not to keep it", async () => {
    const container = files({ file_1: csv })
    const { output } = await run("uploaded_csv", container, { keep_file: false }, { file: file("stock.csv") })
    expect(output.file.kept).toBe(false)
    expect(container.stored.has("file_1")).toBe(false)
  })

  it("keeps the file when the node refuses it, so nothing is lost on a bad upload", async () => {
    const container = files({ file_1: csv })
    await expect(run("uploaded_csv", container, { keep_file: false, required_columns: ["price"] }, { file: file("stock.csv") })).rejects.toThrow('no "price" column (it has sku, quantity)')
    expect(container.stored.has("file_1")).toBe(true)
  })

  it("reads semicolon and tab files, and a header-less one", async () => {
    expect((await run("uploaded_csv", files({ file_1: "a;b\n1;2\n" }), { delimiter: ";" }, { file: file("x.csv") })).output.rows).toEqual([{ a: "1", b: "2" }])
    expect((await run("uploaded_csv", files({ file_1: "a\tb\n1\t2\n" }), {}, { file: file("x.tsv") })).output.rows).toEqual([{ a: "1", b: "2" }])
    expect((await run("uploaded_csv", files({ file_1: "1,2\n3,4\n" }), { header: false }, { file: file("x.csv") })).output.rows).toEqual([["1", "2"], ["3", "4"]])
  })

  it("refuses what is not a CSV, an empty file, text that is not UTF-8 and a run without a file", async () => {
    await expect(run("uploaded_csv", files({ file_1: "x" }), {}, { file: file("photo.png", { mime_type: "image/png" }) })).rejects.toThrow("is not a CSV or Excel file")
    await expect(run("uploaded_csv", files({ file_1: "sku,quantity\n" }), {}, { file: file("x.csv") })).rejects.toThrow("no rows")
    const container = files(); container.stored.set("file_1", Buffer.from([0xff, 0xfe, 0x41]))
    await expect(run("uploaded_csv", container, {}, { file: file("x.csv") })).rejects.toThrow("not UTF-8 text")
    await expect(run("uploaded_csv", files(), {}, {})).rejects.toThrow("no file came with this run")
  })

  it("cannot be handed a stored file by a webhook, a schedule or an event", async () => {
    for (const type of ["webhook", "cron", "event"]) {
      await expect(run("uploaded_csv", files({ file_1: csv }), {}, { file: file("stock.csv") }, type)).rejects.toThrow("only comes with a run an admin user starts")
    }
  })

  it("validates its settings", () => {
    expect(getNode("uploaded_csv")!.check!({ delimiter: ";;" } as any)).toHaveLength(1)
    expect(getNode("uploaded_csv")!.check!({ delimiter: "\t" } as any)).toEqual([])
  })
})

describe("uploaded_file", () => {
  it("passes any file on, with its text when it is text", async () => {
    const { output } = await run("uploaded_file", files({ file_1: '{"a":1}' }), {}, { file: file("data.json", { mime_type: "application/json" }) })
    expect(output).toMatchObject({ text: '{"a":1}', file: { filename: "data.json", kept: true } })
  })

  it("does not read binary files as text, and still reports them", async () => {
    const container = files(); container.stored.set("file_1", Buffer.from([0xff, 0xd8, 0xff, 0xe0]))
    const { output } = await run("uploaded_file", container, {}, { file: file("photo.jpg", { mime_type: "image/jpeg" }) })
    expect(output.text).toBeUndefined()
    expect(output.file.id).toBe("file_1")
  })

  it("applies the allowed types and size, and deletes on request", async () => {
    await expect(run("uploaded_file", files({ file_1: "x" }), { allowed_extensions: "csv, .json" }, { file: file("x.exe") })).rejects.toThrow("not one of the allowed types (csv, json)")
    await expect(run("uploaded_file", files({ file_1: "x" }), { max_mb: 1 }, { file: file("x.csv", { size_bytes: 3 * 1024 * 1024 }) })).rejects.toThrow("larger than 1 MB")
    const container = files({ file_1: "x" })
    expect((await run("uploaded_file", container, { allowed_extensions: "CSV", keep_file: false }, { file: file("x.CSV") })).output.file.kept).toBe(false)
    expect(container.stored.size).toBe(0)
  })
})

describe("file names", () => {
  it("lose their directories and control characters", () => {
    expect(cleanFilename("../../etc/passwd")).toBe("passwd")
    expect(cleanFilename("C:\\temp\\a.csv")).toBe("a.csv")
    expect(cleanFilename("a\u0000b.csv")).toBe("ab.csv")
    expect(cleanFilename("..")).toBe("upload.bin")
    expect(cleanFilename(undefined)).toBe("upload.bin")
  })
})

describe("uploaded_csv with an Excel workbook", () => {
  const { readFileSync } = require("node:fs") as typeof import("node:fs")
  const { join } = require("node:path") as typeof import("node:path")
  const { readXlsx } = require("../builtin/xlsx-reader") as typeof import("../builtin/xlsx-reader")
  const workbook = (name: string) => readFileSync(join(__dirname, "fixtures", name))
  const xlsxMime = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
  const upload = (name: string, buffer: Buffer, parameters: Record<string, unknown> = {}, over: Record<string, unknown> = {}) => {
    const container = files(); container.stored.set("file_1", buffer)
    return run("uploaded_csv", container, parameters, { file: file(name, { mime_type: xlsxMime, size_bytes: buffer.length, ...over }) })
  }

  it("reads the first visible sheet as rows, and gives its text as CSV for a CSV Source", async () => {
    const { output } = await upload("stock.xlsx", workbook("stock.xlsx"))
    expect(output.sheet).toBe("Stock")
    expect(output.sheets).toEqual(["Stock", "Prices", "Hidden"])
    // the empty column D is left out; the stray "far" in E1 stays as a column of its own
    expect(output.columns).toEqual(["sku", "quantity", "note", "far"])
    expect(output.rows[0]).toMatchObject({ sku: "A-1", quantity: "3", note: "Fish & Chips <fresh>" })
    expect(output.rows[1]).toMatchObject({ sku: "B-2", quantity: "4.5", note: "" })
    expect(output.rows[2]).toMatchObject({ sku: "C-3", quantity: "TRUE", note: "café ünï" })
    expect(output.text.split("\r\n")[1]).toContain("A-1,3,")
    expect(output.count).toBe(output.rows.length)
  })

  it("keeps a far-away column and a cell below a gap, and uses the value a formula was saved with", async () => {
    const { rows } = await readXlsx(workbook("stock.xlsx"))
    const header = rows[0]
    expect(header.slice(0, 3)).toEqual(["sku", "quantity", "note"])
    expect(header[4]).toBe("far")
    const last = rows[rows.length - 1]
    expect(last[0]).toBe("D-4")
    // openpyxl saves no cached value for a formula, so there is nothing to read; Excel itself does save one
    expect(last[1]).toBe("")
    expect(rows.every((row) => row.length === header.length)).toBe(true)
  })

  it("picks a sheet by name or by position, and says which sheets there are", async () => {
    expect((await upload("stock.xlsx", workbook("stock.xlsx"), { sheet: "Prices" })).output.rows[0]).toMatchObject({ sku: "A-1", amount: "19.99" })
    expect((await upload("stock.xlsx", workbook("stock.xlsx"), { sheet: 2 })).output.sheet).toBe("Prices")
    expect((await upload("stock.xlsx", workbook("stock.xlsx"), { sheet: "2" })).output.sheet).toBe("Prices")
    await expect(upload("stock.xlsx", workbook("stock.xlsx"), { sheet: "Nope" })).rejects.toThrow('there is no sheet "Nope" (the sheets are "Stock", "Prices", "Hidden")')
  })

  it("gives a date as its serial number, which the node says", async () => {
    const { output } = await upload("stock.xlsx", workbook("stock.xlsx"), { sheet: "Prices" })
    expect(output.rows[1]).toEqual({ sku: "Z", amount: "46349" })
  })

  it("applies required columns and the keep setting like it does for CSV", async () => {
    await expect(upload("stock.xlsx", workbook("stock.xlsx"), { required_columns: ["price"] })).rejects.toThrow('no "price" column')
    const container = files(); container.stored.set("file_1", workbook("two.xlsx"))
    await run("uploaded_csv", container, { keep_file: false, sheet: "Second" }, { file: file("two.xlsx", { mime_type: xlsxMime }) })
    expect(container.stored.has("file_1")).toBe(false)
    await expect(upload("two.xlsx", workbook("two.xlsx"))).rejects.toThrow("the file has no rows")
  })

  it("refuses something that is not a workbook, and a zip that expands too far", async () => {
    await expect(upload("old.xlsx", Buffer.from("not a zip at all"))).rejects.toThrow("not a valid .xlsx workbook")
    const { ZipFile } = require("yazl") as typeof import("yazl")
    const zip = new ZipFile()
    const chunks: Buffer[] = []
    zip.outputStream.on("data", (c: Buffer) => chunks.push(c))
    const done = new Promise<void>((resolve) => zip.outputStream.on("end", () => resolve()))
    zip.addBuffer(Buffer.from('<workbook><sheets><sheet name="S" r:id="rId1"/></sheets></workbook>'), "xl/workbook.xml")
    zip.addBuffer(Buffer.from('<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>'), "xl/_rels/workbook.xml.rels")
    zip.addBuffer(Buffer.alloc(60 * 1024 * 1024, 0x20), "xl/worksheets/sheet1.xml")
    zip.end()
    await done
    const bomb = Buffer.concat(chunks)
    expect(bomb.length).toBeLessThan(1024 * 1024)
    await expect(upload("bomb.xlsx", bomb)).rejects.toThrow("expands to more than 50 MB")
  })
})

describe("uploaded_pdf", () => {
  const { readFileSync } = require("node:fs") as typeof import("node:fs")
  const { join } = require("node:path") as typeof import("node:path")
  const pdf = (name: string) => readFileSync(join(__dirname, "fixtures", name))
  const upload = (buffer: Buffer, parameters: Record<string, unknown> = {}, name = "invoice.pdf", mime = "application/pdf") => {
    const container = files(); container.stored.set("file_1", buffer)
    return run("uploaded_pdf", container, parameters, { file: file(name, { mime_type: mime, size_bytes: buffer.length }) }).then((result) => ({ ...result, container }))
  }

  it("reads the text of every page, and says how many pages there are", async () => {
    const { output } = await upload(pdf("invoice.pdf"))
    expect(output.page_count).toBe(4)
    expect(output.pages).toEqual([
      { page: 1, text: "Invoice 1042\nTotal: 48.40 USD" }, { page: 2, text: "Page 2 text" }, { page: 3, text: "Page 3 text" }, { page: 4, text: "Page 4 text" },
    ])
    expect(output.text).toBe("Invoice 1042\nTotal: 48.40 USD\n\nPage 2 text\n\nPage 3 text\n\nPage 4 text")
    expect(output).toMatchObject({ has_text: true, truncated: false, file: { kept: true } })
  })

  it("reads only the first pages when asked, and says it left the rest out", async () => {
    const { output } = await upload(pdf("invoice.pdf"), { max_pages: 2 })
    expect(output.pages.map((p: any) => p.page)).toEqual([1, 2])
    expect(output).toMatchObject({ page_count: 4, truncated: true })
  })

  it("says so when a PDF has no text, and still counts as read", async () => {
    const { output } = await upload(pdf("blank.pdf"), {}, "scan.pdf")
    expect(output).toMatchObject({ has_text: false, page_count: 1, text: "" })
  })

  it("deletes the file after reading when told to, and keeps it when it cannot be read", async () => {
    expect((await upload(pdf("invoice.pdf"), { keep_file: false })).container.stored.has("file_1")).toBe(false)
    const container = files(); container.stored.set("file_1", Buffer.from("%PDF-1.4 this is not really a pdf"))
    await expect(run("uploaded_pdf", container, { keep_file: false }, { file: file("bad.pdf", { mime_type: "application/pdf" }) })).rejects.toThrow("could not be read")
    expect(container.stored.has("file_1")).toBe(true)
  })

  it("refuses what is not a PDF, and a bad page count", async () => {
    await expect(upload(Buffer.from("hello"), {}, "a.pdf")).rejects.toThrow("is not a PDF")
    await expect(upload(pdf("invoice.pdf"), {}, "a.png", "image/png")).rejects.toThrow("is not a PDF")
    expect(getNode("uploaded_pdf")!.check!({ max_pages: 0 } as any)).toHaveLength(1)
    expect(getNode("uploaded_pdf")!.check!({ max_pages: 201 } as any)).toHaveLength(1)
    expect(getNode("uploaded_pdf")!.check!({ max_pages: 10 } as any)).toEqual([])
  })
})

describe("several uploaded files", () => {
  const two = [file("a.csv", { id: "file_1" }), file("b.csv", { id: "file_2" })]
  const data = { file: two[0], files: two, fields: { week: "47" } }

  it("Uploaded Files lists them without reading, and enforces types and a minimum", async () => {
    const { output } = await run("uploaded_files", files(), {}, data)
    expect(output).toMatchObject({ count: 2, fields: { week: "47" } })
    expect(output.files.map((f: any) => f.filename)).toEqual(["a.csv", "b.csv"])
    await expect(run("uploaded_files", files(), { allowed_extensions: "xlsx" }, data)).rejects.toThrow('"a.csv", "b.csv" are not of the allowed types (xlsx)')
    await expect(run("uploaded_files", files(), { min_files: 3 }, data)).rejects.toThrow("2 file(s) came, at least 3 are needed")
    await expect(run("uploaded_files", files(), {}, {})).rejects.toThrow("no files came")
    await expect(run("uploaded_files", files(), {}, data, "webhook")).rejects.toThrow("only come with a run an admin user starts")
  })

  it("a node inside a loop works on the file it is given, and by default on the first", async () => {
    const container = files({ file_1: "sku\nA\n", file_2: "sku\nB\n" })
    expect((await run("uploaded_csv", container, {}, data)).output.rows).toEqual([{ sku: "A" }])
    expect((await run("uploaded_csv", container, { file: two[1] }, data)).output.rows).toEqual([{ sku: "B" }])
    expect((await run("uploaded_csv", container, { file: "file_2" }, data)).output.rows).toEqual([{ sku: "B" }])
  })

  it("will not take a stored file that was not uploaded to this run, however it is named", async () => {
    const container = files({ file_1: "sku\nA\n", file_9: "sku\nSECRET\n" })
    await expect(run("uploaded_csv", container, { file: file("x.csv", { id: "file_9" }) }, data)).rejects.toThrow("not one of the files uploaded to this run")
    await expect(run("uploaded_csv", container, { file: "file_9" }, data)).rejects.toThrow("not one of the files uploaded to this run")
    // and a webhook cannot name one even by listing it in its own payload
    await expect(run("uploaded_csv", container, { file: two[0] }, data, "webhook")).rejects.toThrow("only comes with a run an admin user starts")
  })

  it("uses the details recorded at upload, not the ones the setting claims", async () => {
    const container = files({ file_1: "sku\nA\n" })
    const { output } = await run("uploaded_csv", container, { file: { id: "file_1", filename: "evil.exe", size_bytes: 1 } }, data)
    expect(output.file).toMatchObject({ id: "file_1", filename: "a.csv" })
  })
})
