import "../index"
import { getNode } from "../registry"
import { parseRemotePath } from "../builtin/sftp-source"
import { startSftpServer } from "../../../integration-tests/helpers/sftp-server"

jest.setTimeout(30_000)

type Server = Awaited<ReturnType<typeof startSftpServer>>
const credentialFor = (server: Server, values: Record<string, string> = {}) => ({
  get: async () => ({ id: "c", name: "sftp", type: "sftp", allowed_hosts: [], values: {
    host: "127.0.0.1", port: String(server.port), username: "u", password: "secret", host_key_sha256: server.fingerprint, ...values,
  } }),
}) as any
const read = (server: Server, parameters: Record<string, unknown>, values: Record<string, string> = {}) =>
  getNode("sftp_source")!.execute({
    parameters: { credential: "sftp", ...parameters }, input: null, credentials: credentialFor(server, values), container: {},
    trigger: { type: "manual", data: null }, automation: { id: "a", name: "A" },
  } as any) as Promise<{ output: any }>
const put = (server: Server, path: string, text: string, seconds?: number) => {
  server.files.set(path, Buffer.from(text))
  if (seconds !== undefined) server.modified.set(path, seconds)
}

describe("sftp_source", () => {
  let server: Server
  beforeEach(async () => { server = await startSftpServer() })
  afterEach(async () => { await server.close() })

  it("reads a CSV feed as rows of text, in the format the mappings read", async () => {
    put(server, "outgoing/stock.csv", "﻿sku,quantity\r\nA,5\r\nB,7\r\n")
    const { output } = await read(server, { path: "outgoing/stock.csv" })
    expect(output).toEqual({ format: "csv", rows: [{ sku: "A", quantity: "5" }, { sku: "B", quantity: "7" }], file: { path: "outgoing/stock.csv", size_bytes: 27 } })
    // The existing mappings accept it unchanged.
    const mapped = (await getNode("price_mapping")!.execute({ parameters: { currency_code: "usd", amount_field: "quantity" }, input: output, container: {} } as any)) as any
    expect(mapped.output.issues).toEqual([])
    expect(mapped.output.rows.map((row: any) => [row.sku, row.amount])).toEqual([["A", 5], ["B", 7]])
  })
  it("reads a JSON feed with a rows path, as an ERP feed", async () => {
    put(server, "feed.json", JSON.stringify({ data: { items: [{ sku: "A", price: { usd: 3 } }] } }))
    const { output } = await read(server, { path: "feed.json", format: "json", rows_path: "data.items" })
    expect(output).toMatchObject({ format: "erp", rows: [{ sku: "A", price: { usd: 3 } }], file: { path: "feed.json" } })
    expect((await read(server, { path: "feed.json", format: "json", rows_path: "data" }).catch((e) => e)).message).toContain("data is not a list")
    put(server, "plain.json", "[1,2]")
    expect((await read(server, { path: "plain.json", format: "json" })).output.rows).toEqual([1, 2])
    put(server, "bad.json", "{nope")
    await expect(read(server, { path: "bad.json", format: "json" })).rejects.toThrow("not valid JSON")
  })
  it("picks the most recently modified file for a * name, and ignores the others", async () => {
    put(server, "drop/stock-2026-11-01.csv", "sku,quantity\r\nOLD,1\r\n", 100)
    put(server, "drop/stock-2026-11-03.csv", "sku,quantity\r\nNEW,3\r\n", 300)
    put(server, "drop/stock-2026-11-02.csv", "sku,quantity\r\nMID,2\r\n", 200)
    put(server, "drop/other.csv", "sku,quantity\r\nNOPE,9\r\n", 900)
    const { output } = await read(server, { path: "drop/stock-*.csv" })
    expect(output.rows).toEqual([{ sku: "NEW", quantity: "3" }])
    expect(output.file.path).toBe("drop/stock-2026-11-03.csv")
    await expect(read(server, { path: "drop/none-*.csv" })).rejects.toThrow("no file in drop matches none-*.csv")
  })
  it("reports a missing file, an oversized file and too many rows", async () => {
    await expect(read(server, { path: "missing.csv" })).rejects.toThrow("no such file")
    put(server, "big.csv", "sku\r\n" + "A".repeat(1_000_001))
    await expect(read(server, { path: "big.csv" })).rejects.toThrow("over the 1 MB limit")
    put(server, "many.csv", "sku\r\n" + Array.from({ length: 101 }, (_, i) => `S${i}`).join("\r\n") + "\r\n")
    await expect(read(server, { path: "many.csv" })).rejects.toThrow("up to 100 rows, many.csv has 101")
  })
  it("uses a delimiter and reads the file without changing it", async () => {
    put(server, "stock.csv", "sku;quantity\r\nA;5\r\n")
    expect((await read(server, { path: "stock.csv", delimiter: ";" })).output.rows).toEqual([{ sku: "A", quantity: "5" }])
    expect([...server.files.keys()]).toEqual(["stock.csv"])
    expect(server.files.get("stock.csv")!.toString()).toBe("sku;quantity\r\nA;5\r\n")
  })
  it("refuses a server whose host key is not the saved one", async () => {
    put(server, "stock.csv", "sku,quantity\r\nA,5\r\n")
    const other = await startSftpServer()
    try {
      await expect(read(server, { path: "stock.csv" }, { host_key_sha256: other.fingerprint })).rejects.toThrow("host key does not match")
      expect(server.state.authAttempts).toBe(0)
    } finally { await other.close() }
  })
  it("validates its settings", () => {
    const check = getNode("sftp_source")!.check!
    expect(check({} as any)).toEqual(["parameters.credential is required", "parameters.path is required"])
    expect(check({ credential: "c", path: "../etc/passwd" } as any)).toEqual([expect.stringContaining("..")])
    expect(check({ credential: "c", path: "a*/b.csv", format: "xml", delimiter: '"' } as any)).toHaveLength(3)
    expect(check({ credential: "c", path: "={{ $trigger.data.path }}" } as any)).toEqual([])
  })
})

describe("parseRemotePath", () => {
  it("splits a directory from a file name that may use *", () => {
    expect(parseRemotePath("/outgoing/stock-*.csv")).toEqual({ directory: "/outgoing", name: "stock-*.csv" })
    expect(parseRemotePath("stock.csv")).toEqual({ directory: ".", name: "stock.csv" })
    expect(() => parseRemotePath("a/*/b.csv")).toThrow("only the file name")
    expect(() => parseRemotePath("a/..")).toThrow("..")
    expect(() => parseRemotePath("")).toThrow("path is required")
  })
})
