import { createHmac } from "node:crypto"
import "../index"
import { getNode } from "../registry"

const run = async (type: string, parameters: Record<string, unknown>, input: unknown = null) => {
  const node = getNode(type)!
  const problems = node.check?.(parameters as any) ?? []
  expect(problems).toEqual([])
  return (await node.execute({ parameters, input, trigger: { type: "manual", data: null }, automation: { id: "a", name: "A" }, container: {} as any })).output as any
}
const fails = (type: string, parameters: Record<string, unknown>, input: unknown = null) => run(type, parameters, input).then(() => "ok", (e) => e.message as string)

describe("date_time", () => {
  it("adds and subtracts, clamping month ends", async () => {
    expect(await run("date_time", { operation: "add", value: "2026-01-31", amount: 1, unit: "months" })).toBe("2026-02-28T00:00:00.000Z")
    expect(await run("date_time", { operation: "subtract", value: "2026-03-01T10:00:00Z", amount: 36, unit: "hours" })).toBe("2026-02-27T22:00:00.000Z")
    expect(await run("date_time", { operation: "add", value: "2024-02-29", amount: 1, unit: "years" })).toBe("2025-02-28T00:00:00.000Z")
  })
  it("measures the time between dates", async () => {
    expect(await run("date_time", { operation: "diff", value: "2026-03-03", other: "2026-03-01", unit: "days" })).toBe(2)
    expect(await run("date_time", { operation: "diff", value: "2026-03-30", other: "2026-01-31", unit: "months" })).toBe(1)
    expect(await run("date_time", { operation: "diff", value: "2026-01-01", other: "2026-03-01", unit: "months" })).toBe(-2)
  })
  it("finds the start and end of a period, with weeks starting on Monday", async () => {
    expect(await run("date_time", { operation: "start_of", value: "2026-03-04T15:00:00Z", unit: "week" })).toBe("2026-03-02T00:00:00.000Z")
    expect(await run("date_time", { operation: "end_of", value: "2026-02-10", unit: "month" })).toBe("2026-02-28T23:59:59.999Z")
  })
  it("formats, with a time zone, and can keep the input", async () => {
    expect(await run("date_time", { operation: "format", value: "2026-03-01T23:30:00Z", format: "datetime", timezone: "Europe/Paris" })).toBe("2026-03-02 00:30:00")
    expect(await run("date_time", { operation: "format", value: "2026-03-01T00:00:00Z", format: "unix" })).toBe(1772323200)
    expect(await run("date_time", { operation: "format", value: "2026-03-01", format: "date", as: "day" }, { id: 1 })).toEqual({ id: 1, day: "2026-03-01" })
  })
  it("explains bad input", async () => {
    expect(await fails("date_time", { operation: "format", value: "not a date" })).toMatch(/not a valid date/)
    expect(await fails("date_time", { operation: "format", value: "2026-03-01", timezone: "Mars/Base", format: "date" })).toMatch(/time zone/)
    expect(getNode("date_time")!.check!({ operation: "add", unit: "fortnights", amount: 1 }).join()).toMatch(/unit/)
  })
})

describe("crypto", () => {
  it("hashes and signs", async () => {
    expect(await run("crypto", { operation: "hash", value: "abc" })).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad")
    expect(await run("crypto", { operation: "hmac", value: "body", secret: "k", encoding: "base64" })).toBe(createHmac("sha256", "k").update("body").digest("base64"))
  })
  it("verifies a signature without accepting a wrong one", async () => {
    const signature = `sha256=${createHmac("sha256", "k").update("body").digest("hex")}`
    expect(await run("crypto", { operation: "verify_hmac", value: "body", secret: "k", signature })).toBe(true)
    expect(await run("crypto", { operation: "verify_hmac", value: "body!", secret: "k", signature })).toBe(false)
    expect(await run("crypto", { operation: "verify_hmac", value: "body", secret: "k", signature: "zz" })).toBe(false)
  })
  it("makes ids, tokens and base64", async () => {
    expect(await run("crypto", { operation: "uuid" })).toMatch(/^[0-9a-f-]{36}$/)
    expect(await run("crypto", { operation: "random", length: 8 })).toHaveLength(16)
    expect(await run("crypto", { operation: "base64_decode", value: await run("crypto", { operation: "base64_encode", value: "héllo" }) })).toBe("héllo")
  })
  it("rejects bad lengths and a missing secret", async () => {
    expect(getNode("crypto")!.check!({ operation: "random", length: 5000 }).join()).toMatch(/1 to 1024/)
    expect(await fails("crypto", { operation: "random", length: 5000 })).toMatch(/1 to 1024/)
    expect(getNode("crypto")!.check!({ operation: "hmac" }).join()).toMatch(/secret/)
  })
})

describe("csv", () => {
  const text = 'id,name,note\r\n1,"Smith, A","said ""hi"""\r\n2,Bo,"two\nlines"\r\n'
  it("parses quoted fields into objects", async () => {
    expect(await run("csv", { operation: "parse", text })).toEqual([
      { id: "1", name: "Smith, A", note: 'said "hi"' },
      { id: "2", name: "Bo", note: "two\nlines" },
    ])
  })
  it("parses without a header, with another delimiter, and from the input", async () => {
    expect(await run("csv", { operation: "parse", delimiter: ";", header: false }, "a;b\n1;2")).toEqual([["a", "b"], ["1", "2"]])
  })
  it("rejects unclosed quotes and repeated column names", async () => {
    expect(await fails("csv", { operation: "parse", text: 'a\n"x' })).toMatch(/not closed/)
    expect(await fails("csv", { operation: "parse", text: "a,a\n1,2" })).toMatch(/different/)
  })
  it("writes text that parses back to the same items", async () => {
    const items = [{ id: 1, name: "Smith, A", note: 'said "hi"' }, { id: 2, name: "Bo", note: "two\nlines" }]
    const written = await run("csv", { operation: "stringify" }, items)
    expect(written.split("\r\n")[0]).toBe("id,name,note")
    expect(await run("csv", { operation: "parse", text: written })).toEqual(items.map((i) => ({ ...i, id: String(i.id) })))
    expect(await run("csv", { operation: "stringify", columns: ["name"], header: false }, items)).toBe('"Smith, A"\r\nBo')
  })
})

describe("remove_duplicates", () => {
  const rows = [{ id: 1, v: "a" }, { id: 2, v: "b" }, { id: 1, v: "c" }, { id: 2, v: "b" }]
  it("keeps the first or the last of each key, in order", async () => {
    expect(await run("remove_duplicates", { fields: ["id"] }, rows)).toEqual([{ id: 1, v: "a" }, { id: 2, v: "b" }])
    expect(await run("remove_duplicates", { fields: ["id"], keep: "last" }, rows)).toEqual([{ id: 1, v: "c" }, { id: 2, v: "b" }])
  })
  it("compares whole items regardless of key order", async () => {
    expect(await run("remove_duplicates", {}, [{ a: 1, b: 2 }, { b: 2, a: 1 }, { a: 1 }])).toEqual([{ a: 1, b: 2 }, { a: 1 }])
  })
})

describe("compare_datasets", () => {
  it("splits two lists by key", async () => {
    const a = [{ id: 1, n: "x" }, { id: 2, n: "y" }, { id: 3, n: "z" }]
    const b = [{ id: 2, n: "y" }, { id: 3, n: "Z" }, { id: 4, n: "w" }]
    expect(await run("compare_datasets", { a, b, key: "id" })).toEqual({
      only_a: [{ id: 1, n: "x" }],
      only_b: [{ id: 4, n: "w" }],
      same: [{ id: 2, n: "y" }],
      different: [{ key: 3, a: { id: 3, n: "z" }, b: { id: 3, n: "Z" } }],
    })
    expect((await run("compare_datasets", { a, b, key: "id", fields: ["id"] })).different).toEqual([])
  })
  it("refuses repeated or missing keys and a missing list B", async () => {
    expect(await fails("compare_datasets", { a: [{ id: 1 }, { id: 1 }], b: [], key: "id" })).toMatch(/more than once/)
    expect(await fails("compare_datasets", { a: [{ x: 1 }], b: [], key: "id" })).toMatch(/no "id"/)
    expect(await fails("compare_datasets", { a: [], key: "id" })).toMatch(/list B/)
  })
})

describe("no_op", () => {
  it("passes the input on", async () => {
    expect(await run("no_op", {}, { a: 1 })).toEqual({ a: 1 })
  })
})
