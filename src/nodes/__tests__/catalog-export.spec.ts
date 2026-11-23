import "../index"
import { readCatalog } from "../../export/catalog"
import { formatCsv, parseCsvItems } from "../builtin/csv"
import { fileUploadNode } from "../builtin/file-upload"
import { httpRequestNode } from "../builtin/http-request"
import { s3UploadNode } from "../builtin/s3-upload"
import { getNode } from "../registry"

const price = (amount: number, currency_code: string, extra: Record<string, unknown> = {}) =>
  ({ amount, currency_code, price_list_id: null, min_quantity: null, max_quantity: null, rules_count: 0, ...extra })
const variant = (sku: string, title: string, size: string, prices: unknown[] = []) =>
  ({ sku, title, options: [{ value: size, option: { title: "Size" } }], price_set: { prices } })
const shirt = { id: "p1", handle: "blue-shirt", title: "Blue shirt", description: "Soft", status: "published", variants: [
  variant("S-2", "M", "M", [price(21, "usd"), price(19, "usd", { price_list_id: "plist" }), price(18, "usd", { min_quantity: 10 }), price(17, "eur")]),
  variant("S-1", "S", "S", [price(20, "usd")]),
] }
const mug = { id: "p2", handle: "mug", title: "=Mug", description: null, status: "draft", variants: [] }

const catalog = (products: unknown[]) => {
  const pages: number[] = []
  const container = {
    resolve: () => ({
      graph: async ({ filters, pagination }: any) => {
        pages.push(pagination.skip)
        const matching = (products as any[]).filter((product) => !filters.status || product.status === filters.status)
        return { data: matching.slice(pagination.skip, pagination.skip + pagination.take) }
      },
    }),
  } as any
  return Object.assign(container, { pages })
}

describe("readCatalog", () => {
  it("makes one row per variant in SKU order, with option and price columns", async () => {
    const result = await readCatalog(catalog([shirt, mug]), { status: "", currencies: ["usd", "eur"], maxRows: 100 }) as any
    expect(result.products).toBe(2)
    expect(result.columns).toEqual(["handle", "title", "description", "status", "sku", "variant_title", "Size", "price_usd", "price_eur"])
    expect(result.rows.map((row: any) => [row.sku, row.Size, row.price_usd, row.price_eur])).toEqual([
      ["S-1", "S", 20, ""], ["S-2", "M", 21, 17], ["", "", "", ""],
    ])
    expect(result.rows[2]).toMatchObject({ handle: "mug", description: "", status: "draft", sku: "" })
  })
  it("uses only the unconditional base price, not list, tiered or rule prices", async () => {
    const [, second] = (await readCatalog(catalog([shirt]), { status: "", currencies: ["usd"], maxRows: 10 }) as any).rows
    expect(second.price_usd).toBe(21)
  })
  it("filters by status and adds no price columns by default", async () => {
    const result = await readCatalog(catalog([shirt, mug]), { status: "draft", currencies: [], maxRows: 10 }) as any
    expect(result.rows).toHaveLength(1)
    expect(result.columns).toEqual(["handle", "title", "description", "status", "sku", "variant_title"])
  })
  it("reads every page", async () => {
    const many = Array.from({ length: 250 }, (_, index) => ({ ...mug, id: `p${index}`, handle: `mug-${index}` }))
    const container = catalog(many)
    expect(((await readCatalog(container, { status: "", currencies: [], maxRows: 1000 }) as any).products)).toBe(250)
    expect(container.pages).toEqual([0, 100, 200])
  })
  it("fails fast instead of truncating when there are too many rows", async () => {
    expect(await readCatalog(catalog([shirt, mug]), { status: "", currencies: [], maxRows: 2 })).toEqual({ tooMany: true })
  })
  it("keeps an option named like a fixed column from overwriting it", async () => {
    const odd = { ...mug, variants: [{ sku: "X", title: "X", options: [{ value: "v", option: { title: "sku" } }] }] }
    const result = await readCatalog(catalog([odd]), { status: "", currencies: [], maxRows: 10 }) as any
    expect(result.rows[0]).toMatchObject({ sku: "X", "sku (option)": "v" })
  })
})

describe("formatCsv", () => {
  it("quotes cells and protects text from spreadsheet formulas, not numbers", () => {
    const text = formatCsv(["a", "b"], [{ a: "=SUM(1)", b: -5 }, { a: 'say "hi", ok', b: "+1" }, { a: "line\nbreak", b: "" }])
    expect(text).toBe('a,b\r\n\'=SUM(1),-5\r\n"say ""hi"", ok",\'+1\r\n"line\nbreak",\r\n')
  })
  it("can leave text exactly as it is, drop the header and change the delimiter", () => {
    expect(formatCsv(["a", "b"], [{ a: "=x", b: "y;z" }], { neutralizeFormulas: false, header: false, delimiter: ";" })).toBe('=x;"y;z"\r\n')
  })
  it("round-trips through the CSV parser", () => {
    const rows = [{ a: "x,y", b: 'q"r' }, { a: "plain", b: "" }]
    expect(parseCsvItems(formatCsv(["a", "b"], rows, { neutralizeFormulas: false }), ",", true)).toEqual(rows)
  })
})

const run = async (type: string, parameters: Record<string, unknown>, input: unknown, extra: Record<string, unknown> = {}) =>
  getNode(type)!.execute({ parameters, input, container: {}, trigger: { type: "manual", data: null }, automation: { id: "a", name: "A" }, ...extra } as any) as Promise<any>

describe("formats", () => {
  const input = { columns: ["a"], rows: [{ a: "1" }, { a: "=2" }] }
  it("writes CSV and JSON with the extension and type the root needs", async () => {
    expect((await run("catalog_csv_format", {}, input)).output).toEqual({ content: "a\r\n1\r\n'=2\r\n", mime_type: "text/csv", extension: "csv" })
    expect((await run("catalog_json_format", {}, input)).output).toEqual({ content: '[{"a":"1"},{"a":"=2"}]', mime_type: "application/json", extension: "json" })
    expect((await run("catalog_json_format", { pretty: true }, input)).output.content).toContain('\n  {\n')
  })
  it("rejects a bad delimiter and input that is not an export", async () => {
    await expect(run("catalog_csv_format", { delimiter: '"' }, input)).rejects.toThrow("single character")
    await expect(run("catalog_json_format", {}, { rows: [] })).rejects.toThrow("rows of an export")
  })
})

describe("destinations", () => {
  const input = { filename: "catalog.csv", content: "a\r\n1\r\n", mime_type: "text/csv", rows: 1 }
  afterEach(() => jest.restoreAllMocks())
  it("hands the content to the File Module upload, private by default", async () => {
    const upload = jest.spyOn(fileUploadNode, "execute").mockResolvedValue({ output: { id: "f1" } } as any)
    await run("catalog_file_destination", {}, input)
    expect(upload.mock.calls[0][0].parameters).toEqual({ content: input.content, filename: "catalog.csv", mime_type: "text/csv", access: "private" })
    await run("catalog_file_destination", { filename: "other.csv", access: "public" }, input)
    expect(upload.mock.calls[1][0].parameters).toMatchObject({ filename: "other.csv", access: "public" })
  })
  it("uploads to S3 under the file name, a folder, or an exact key", async () => {
    const upload = jest.spyOn(s3UploadNode, "execute").mockResolvedValue({ output: {} } as any)
    for (const key of [undefined, "exports/", "fixed/name.csv"]) await run("catalog_s3_destination", { credential: "c", bucket: "b", key }, input)
    expect(upload.mock.calls.map(([args]) => (args.parameters as any).key)).toEqual(["catalog.csv", "exports/catalog.csv", "fixed/name.csv"])
    expect(upload.mock.calls[0][0].parameters).toMatchObject({ operation: "upload", credential: "c", bucket: "b", content: input.content, content_type: "text/csv" })
  })
  it("sends the content over HTTP with the format's content type unless overridden", async () => {
    const request = jest.spyOn(httpRequestNode, "execute").mockResolvedValue({ output: { status: 200 } } as any)
    await run("catalog_http_destination", { url: "https://example.com/in", headers: { "X-Key": "1" } }, input)
    await run("catalog_http_destination", { url: "https://example.com/in", method: "POST", headers: { "Content-Type": "text/plain" } }, input)
    expect(request.mock.calls[0][0].parameters).toMatchObject({ url: "https://example.com/in", method: "PUT", body: input.content, headers: { "Content-Type": "text/csv", "X-Key": "1" }, fail_on_error_status: true })
    expect(request.mock.calls[1][0].parameters).toMatchObject({ method: "POST", headers: { "Content-Type": "text/plain" } })
  })
  it("validates settings and needs an export as input", async () => {
    expect(getNode("catalog_s3_destination")!.check!({} as any)).toHaveLength(2)
    expect(getNode("catalog_http_destination")!.check!({ url: "https://x", method: "DELETE" } as any)).toEqual([expect.stringContaining("PUT or POST")])
    await expect(run("catalog_file_destination", {}, { rows: 1 })).rejects.toThrow("content of an export")
  })
})

describe("catalog_export", () => {
  const attachments = (format: unknown = { content: "csv", mime_type: "text/csv", extension: "csv" }) => {
    const calls: [string, any][] = []
    const runAttachments = async (port: string, input: unknown) => {
      calls.push([port, input])
      return port === "format" ? [{ node_name: "Format", output: format }] : [{ node_name: "Dest", output: { id: "f1" } }]
    }
    return { calls, runAttachments }
  }
  it("formats the catalog and sends it to every destination", async () => {
    const { calls, runAttachments } = attachments()
    const { branch, output } = await run("catalog_export", { filename: "weekly", price_currencies: "USD, eur" }, null, { container: catalog([shirt, mug]), runAttachments })
    expect(branch).toBe("exported")
    expect(output).toMatchObject({ status: "exported", filename: "weekly.csv", format: "csv", products: 2, rows: 3, bytes: 3, destinations: [{ node_name: "Dest", output: { id: "f1" } }] })
    expect(calls[0][1].columns).toEqual(expect.arrayContaining(["price_usd", "price_eur"]))
    expect(calls[1]).toEqual(["destinations", { filename: "weekly.csv", content: "csv", mime_type: "text/csv", rows: 3 }])
  })
  it("names the file from the time when none is set", async () => {
    const { runAttachments } = attachments()
    const { output } = await run("catalog_export", {}, null, { container: catalog([mug]), runAttachments })
    expect(output.filename).toMatch(/^catalog-export-\d{4}-\d{2}-\d{2}T[\d-]+Z\.csv$/)
  })
  it("rejects instead of truncating, and rejects an export over the size limit, without sending anything", async () => {
    const { calls, runAttachments } = attachments()
    const tooMany = await run("catalog_export", { max_rows: 1 }, null, { container: catalog([shirt]), runAttachments })
    expect(tooMany).toMatchObject({ branch: "rejected", output: { issues: [expect.stringContaining("more than 1 variants")] } })
    const big = attachments({ content: "x".repeat(10 * 1024 * 1024 + 1), mime_type: "text/csv", extension: "csv" })
    const tooBig = await run("catalog_export", {}, null, { container: catalog([mug]), runAttachments: big.runAttachments })
    expect(tooBig.branch).toBe("rejected")
    expect(calls.filter(([port]) => port === "destinations")).toEqual([])
    expect(big.calls.filter(([port]) => port === "destinations")).toEqual([])
  })
  it("validates its settings", async () => {
    const { runAttachments } = attachments()
    const bad = (parameters: Record<string, unknown>) => run("catalog_export", parameters, null, { container: catalog([]), runAttachments })
    await expect(bad({ status: "archived" })).rejects.toThrow("status must be one of")
    await expect(bad({ price_currencies: "dollars" })).rejects.toThrow("three-letter codes")
    await expect(bad({ max_rows: 0 })).rejects.toThrow("maximum rows")
    await expect(bad({ filename: "a/b" })).rejects.toThrow("slashes")
    await expect(run("catalog_export", {}, null, { container: catalog([]) })).rejects.toThrow("attach a format")
  })
})
