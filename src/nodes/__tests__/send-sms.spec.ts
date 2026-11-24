import "../index"
import { getNode } from "../registry"
import { normalizePhone, smsLength } from "../builtin/sms-text"

const lines: string[] = []
const sent: any[] = []
const container = {
  resolve: (key: string) => {
    if (key === "notification") return { createNotifications: async (p: any) => { sent.push(p); return p.map((_: any, i: number) => ({ id: `n${i + 1}` })) } }
    if (key === "logger") return { info: (line: string) => lines.push(line) }
    throw new Error("not registered")
  },
} as any
const node = getNode("send_sms")!
const run = (parameters: any, input: unknown = { order: 1 }, c: any = container) =>
  node.execute({ parameters, input, container: c, trigger: { type: "manual", data: {} }, automation: { id: "a", name: "Orders" }, run_id: "r1", credentials: { redact: <T,>(v: T) => v } } as any) as Promise<any>

beforeEach(() => { lines.length = 0; sent.length = 0 })

describe("send_sms", () => {
  it("sends one text per number on the sms channel, with the message as text, and reports its length", async () => {
    const { output, logs } = await run({ to: "0241234567, +233 20 555 1212", text: "Your order shipped", country_code: "233", from: "EmmLink" })
    expect(sent[0]).toHaveLength(2)
    expect(sent[0][0]).toMatchObject({ to: "+233241234567", channel: "sms", from: "EmmLink", content: { text: "Your order shipped" }, resource_id: "r1" })
    expect(sent[0][1].to).toBe("+233205551212")
    expect(output).toMatchObject({ order: 1, notification_id: "n1", notification_ids: ["n1", "n2"], sms: { recipients: 2, encoding: "GSM-7", characters: 18, segments: 1 } })
    expect(logs[0]).toBe("sent to +233241234567, +233205551212: 18 characters, 1 message")
  })

  it("sends a template with the incoming data, and sends a number once however often it is listed", async () => {
    const { output } = await run({ to: ["+233241234567", "+233 24 123 4567"], template: "shipped" }, { order: 7 })
    expect(sent[0]).toHaveLength(1)
    expect(sent[0][0]).toMatchObject({ template: "shipped", data: { order: 7 } })
    expect(sent[0][0].content).toBeUndefined()
    expect(output.sms).toEqual({ recipients: 1 })
  })

  it("leaves local numbers as written without a country code, and turns 00 into +", async () => {
    await run({ to: "024 123 4567, 0044 20 7946 0958", text: "hi" })
    expect(sent[0].map((p: any) => p.to)).toEqual(["0241234567", "+442079460958"])
  })

  it("shows the message instead of sending it, with its length, and sends nothing", async () => {
    const { output, logs } = await run({ to: "0241234567", text: "x".repeat(200), country_code: "233", preview_only: true })
    expect(sent).toHaveLength(0)
    expect(lines[0]).toContain("NOTIFICATION [SMS]")
    expect(lines[0]).toContain("To: +233241234567")
    expect(lines[0]).toContain("Length: 200 characters, 2 messages (GSM-7)")
    expect(output).toMatchObject({ notification_id: null, previewed: true, notification: { channel: "sms", to: ["+233241234567"] }, sms: { segments: 2 } })
    expect(logs[0]).toBe("shown, not sent, to +233241234567")
  })

  it("refuses what is not a number, no message, and too many numbers", async () => {
    await expect(run({ to: "0241234567, hello", text: "x" })).rejects.toThrow('"hello" is not a phone number')
    await expect(run({ to: "123", text: "x" })).rejects.toThrow("is not a phone number")
    await expect(run({ to: "0241234567" })).rejects.toThrow("set the message, or a template")
    await expect(run({ to: "0241234567", text: "x", country_code: "ghana" })).rejects.toThrow("digits only")
    const many = Array.from({ length: 101 }, (_, i) => `+23324${String(1000000 + i)}`)
    await expect(run({ to: many, text: "x" })).rejects.toThrow("more than the 100 allowed")
    expect(sent).toHaveLength(0)
  })

  it("explains a missing provider or module", async () => {
    const noProvider = { resolve: () => ({ createNotifications: async () => { throw new Error("Could not find a notification provider for channel: sms") } }) }
    await expect(run({ to: "0241234567", text: "x" }, {}, noProvider)).rejects.toThrow('no notification provider is set up for the "sms" channel')
    await expect(run({ to: "0241234567", text: "x" }, {}, { resolve: () => { throw new Error("x") } })).rejects.toThrow("notification module is not available")
  })

  it("checks before the run, and leaves expressions for the run", () => {
    expect(node.check!({} as any)).toHaveLength(2)
    expect(node.check!({ to: "abc", text: "x" } as any)[0]).toMatch(/not a phone number/)
    expect(node.check!({ to: "0241234567", text: "x", country_code: "ghana" } as any)[0]).toMatch(/digits only/)
    expect(node.check!({ to: "={{ $json.phone }}", text: "x" } as any)).toEqual([])
    expect(node.check!({ to: "0241234567", template: "t" } as any)).toEqual([])
  })
})

describe("sms helpers", () => {
  it("counts GSM-7 and UCS-2 messages, with extended characters taking two", () => {
    expect(smsLength("")).toEqual({ encoding: "GSM-7", characters: 0, segments: 0 })
    expect(smsLength("a".repeat(160))).toEqual({ encoding: "GSM-7", characters: 160, segments: 1 })
    expect(smsLength("a".repeat(161))).toEqual({ encoding: "GSM-7", characters: 161, segments: 2 })
    expect(smsLength("a".repeat(306))).toMatchObject({ segments: 2 })
    expect(smsLength("a".repeat(307))).toMatchObject({ segments: 3 })
    expect(smsLength("€".repeat(80))).toEqual({ encoding: "GSM-7", characters: 160, segments: 1 })
    expect(smsLength("[x]")).toMatchObject({ characters: 5 })
    expect(smsLength("Café 5£")).toMatchObject({ encoding: "GSM-7", segments: 1 })
    expect(smsLength("a".repeat(70) + "ü")).toMatchObject({ encoding: "GSM-7" })
    expect(smsLength("Hi 日本")).toEqual({ encoding: "UCS-2", characters: 5, segments: 1 })
    expect(smsLength("é".repeat(70) + "😀")).toMatchObject({ encoding: "UCS-2", characters: 72, segments: 2 })
    expect(smsLength("日".repeat(70))).toMatchObject({ segments: 1 })
    expect(smsLength("日".repeat(71))).toMatchObject({ segments: 2 })
  })

  it("cleans phone numbers", () => {
    expect(normalizePhone(" (024) 123-4567 ")).toBe("0241234567")
    expect(normalizePhone("024.123.4567", "+233")).toBe("+233241234567")
    expect(normalizePhone("+233241234567", "233")).toBe("+233241234567")
    expect(normalizePhone("0044 20 7946 0958", "233")).toBe("+442079460958")
    expect(normalizePhone("241234567", "233")).toBe("241234567")
    expect([normalizePhone("123"), normalizePhone("12345678901234567"), normalizePhone("hello"), normalizePhone("+")]).toEqual([null, null, null, null])
  })
})
