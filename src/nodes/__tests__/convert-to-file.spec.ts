import "../index"
import { PassThrough } from "node:stream"
import { getNode } from "../registry"
import { readXlsx } from "../builtin/xlsx-reader"
import { columnName, cleanSheetName, writeXlsx } from "../builtin/xlsx-writer"

/** A File Module whose upload stream keeps the bytes it is given. */
function files() {
  const stored = new Map<string, { buffer: Buffer; options: any }>()
  const module = { getUploadStream: async (options: any) => {
    const writeStream = new PassThrough()
    const chunks: Buffer[] = []
    writeStream.on("data", (c) => chunks.push(c))
    const key = `file_${stored.size + 1}`
    const promise = new Promise<{ key: string; url: string }>((resolve) => writeStream.on("end", () => { stored.set(key, { buffer: Buffer.concat(chunks), options }); resolve({ key, url: `https://files.test/${key}` }) }))
    return { writeStream, promise, fileKey: key, url: "" }
  } }
  return Object.assign({ resolve: () => module } as any, { stored })
}
const run = (parameters: Record<string, unknown>, input: unknown = null, container = files()) =>
  (getNode("convert_to_file")!.execute({ parameters, input, trigger: { type: "manual", data: null } as any, automation: { id: "a", name: "A" }, container } as any) as Promise<any>).then((result) => ({ ...result, container }))

const orders = [{ id: "o1", total: 10.5, note: "a, b", paid: true }, { id: "o2", total: 3, note: '=HYPERLINK("x")', extra: { nested: 1 } }]

describe("convert_to_file as CSV", () => {
  it("writes every field of the items, quotes where needed, protects against formulas, and keeps the file", async () => {
    const { output, container } = await run({ format: "csv", items: orders, filename: "orders" })
    expect(output.file).toMatchObject({ id: "file_1", filename: "orders.csv", mime_type: "text/csv" })
    expect(output.rows).toBe(2)
    expect(output.text).toBe('id,total,note,paid,extra\r\no1,10.5,"a, b",true,\r\no2,3,"\'=HYPERLINK(""x"")",,"{""nested"":1}"\r\n')
    expect(container.stored.get("file_1")!.buffer.toString("utf8")).toBe(output.text)
    expect(container.stored.get("file_1")!.options).toMatchObject({ access: "private" })
  })

  it("writes the columns asked for, in that order, takes the data that reached it, and can leave the header out", async () => {
    const { output } = await run({ format: "csv", columns: ["total", "id"], header: false }, orders)
    expect(output.text).toBe("10.5,o1\r\n3,o2\r\n")
    expect((await run({ format: "csv", delimiter: ";", columns: ["id", "note"] }, orders)).output.text).toBe('id;note\r\no1;a, b\r\no2;"\'=HYPERLINK(""x"")"\r\n')
  })

  it("keeps a formula as written when asked, takes lists of lists, and does not double the extension", async () => {
    expect((await run({ format: "csv", columns: ["note"], neutralize_formulas: false }, orders)).output.text).toContain("=HYPERLINK")
    expect((await run({ format: "csv", items: [[1, 2], [3, 4]] })).output.text).toBe("1,2\r\n3,4\r\n")
    expect((await run({ format: "csv", items: orders, filename: "x.csv" })).output.file.filename).toBe("x.csv")
  })

  it("refuses what cannot be a table", async () => {
    await expect(run({ format: "csv", items: [{}, {}] })).rejects.toThrow("there are no columns")
    await expect(run({ format: "csv", items: "nope" })).rejects.toThrow()
    await expect(run({ format: "csv", items: orders, delimiter: '"' })).rejects.toThrow("delimiter")
  })
})

describe("convert_to_file as JSON, text and Excel", () => {
  it("writes JSON, indented on request, from the data that reached it", async () => {
    expect((await run({ format: "json", items: { a: 1 } })).output.text).toBe('{"a":1}')
    expect((await run({ format: "json", pretty: true }, [1])).output.text).toBe("[\n  1\n]")
  })

  it("writes text, and can return it without storing", async () => {
    const stored = await run({ format: "text", text: "héllo", filename: "note" })
    expect(stored.output.file).toMatchObject({ filename: "note.txt", mime_type: "text/plain", size_bytes: 6 })
    expect(stored.container.stored.get("file_1")!.buffer.toString("utf8")).toBe("héllo")
    const loose = await run({ format: "text", text: "x", store: false })
    expect(loose.output).toMatchObject({ filename: "export.txt", text: "x", size_bytes: 1 })
    expect(loose.container.stored.size).toBe(0)
    await expect(run({ format: "text" })).rejects.toThrow("set the text")
  })

  it("makes a workbook that this plugin reads back, with text, numbers, booleans and gaps intact", async () => {
    const { output, container } = await run({ format: "xlsx", items: orders, sheet_name: "Orders", filename: "orders" })
    expect(output.file).toMatchObject({ filename: "orders.xlsx", mime_type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" })
    const buffer = container.stored.get("file_1")!.buffer
    const book = await readXlsx(buffer)
    expect(book.sheet).toBe("Orders")
    expect(book.rows[0]).toEqual(["id", "total", "note", "paid", "extra"])
    expect(book.rows[1]).toEqual(["o1", "10.5", "a, b", "TRUE", ""])
    expect(book.rows[2]).toEqual(["o2", "3", '=HYPERLINK("x")', "", '{"nested":1}'])
  })

  it("keeps characters that XML cannot hold from breaking the workbook", async () => {
    const buffer = await writeXlsx([["a\u0000b", "<&>\"", " lead & trail "]])
    expect((await readXlsx(buffer)).rows[0]).toEqual(["ab", '<&>"', " lead & trail "])
  })

  it("will not leave an Excel file unstored, and checks its settings", async () => {
    await expect(run({ format: "xlsx", items: orders, store: false })).rejects.toThrow("must be kept")
    const check = getNode("convert_to_file")!.check!
    expect(check({ format: "pdf" } as any)).toHaveLength(1)
    expect(check({ format: "xlsx", store: false } as any)).toHaveLength(1)
    expect(check({ format: "csv", sheet_name: "x".repeat(32) } as any)).toHaveLength(1)
    expect(check({ format: "csv" } as any)).toEqual([])
  })

  it("passes public access to the File Module and returns the URL it gives", async () => {
    const { output, container } = await run({ format: "text", text: "x", access: "public" })
    expect(container.stored.get("file_1")!.options.access).toBe("public")
    expect(output.file.url).toBe("https://files.test/file_1")
  })
})

describe("workbook helpers", () => {
  it("names columns and sheets the way Excel does", () => {
    expect([0, 25, 26, 27, 701, 702].map(columnName)).toEqual(["A", "Z", "AA", "AB", "ZZ", "AAA"])
    expect(cleanSheetName("a/b:c*d?[e]")).toBe("a b c d  e")
    expect(cleanSheetName("")).toBe("Sheet1")
    expect(cleanSheetName("x".repeat(40))).toHaveLength(31)
  })
})

describe("pdf_generator", () => {
  it("stores a private, paginated document with repeated headings and Unicode text", async () => {
    const container = files()
    const input = Array.from({ length: 42 }, (_, index) => ({ product: { name: "Café " + index }, qty: index }))
    const { output } = await getNode("pdf_generator")!.execute({
      container, input, parameters: {
        title: "Invoice", issuer: "Accra", text: "Kwame\nOsu", filename: "order.pdf", total: "Total GH₵ 123",
        columns: [{ field: "product.name", label: "Product" }, { field: "qty", label: "Units", align: "right" }],
      },
    } as any)
    expect(output).toMatchObject({ pages: 2, file: { id: "file_1", filename: "order.pdf", mime_type: "application/pdf" } })
    const { buffer, options } = container.stored.get("file_1")!
    expect(options.access).toBe("private")
    const { PDFParse } = require("pdf-parse")
    const reader = new PDFParse({ data: buffer })
    try {
      const result = await reader.getText()
      expect(result.pages[0].text).toContain("Café 0")
      expect(result.pages[1].text).toContain("Product")
      expect(result.pages[1].text).toContain("Café 41")
      expect(result.pages[1].text).toContain("Total GH₵ 123")
    } finally {
      await reader.destroy()
    }
  })
  it("rejects rows without column mappings before storage", async () => {
    await expect(getNode("pdf_generator")!.execute({ parameters: { title: "Report", items: orders } } as any)).rejects.toThrow(/columns/)
  })
})
