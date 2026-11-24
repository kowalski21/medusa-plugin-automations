import "../index"
import { getNode } from "../registry"
import { formatNotificationBox, textOfHtml } from "../builtin/notification-preview"

const lines: string[] = []
const container = { resolve: (key: string) => { if (key !== "logger") throw new Error("no"); return { info: (line: string) => lines.push(line) } } } as any
const session = { redact: <T,>(value: T): T => JSON.parse(JSON.stringify(value).replace(/s3cr3t/g, "[hidden]")) }
const make = (type: string, parameters: any, input: unknown = { order: 1 }, extra: any = {}) =>
  getNode(type)!.execute({ parameters, input, container, trigger: { type: "manual", data: {} }, automation: { id: "a", name: "Orders" }, run_id: "r1", credentials: session, ...extra } as any) as Promise<any>

beforeEach(() => { lines.length = 0 })

describe("show_notification", () => {
  it("prints a box with who, subject and body, and puts what was shown in the output next to the input", async () => {
    const { output, logs } = await make("show_notification", { to: "a@x.com, b@x.com", subject: "On its way", body: "Order 5 shipped", channel: "email" })
    expect(lines).toHaveLength(1)
    expect(lines[0]).toContain('[automation "Orders"]')
    expect(lines[0]).toContain("NOTIFICATION [EMAIL]")
    expect(lines[0]).toContain("To: a@x.com, b@x.com")
    expect(lines[0]).toContain("Subject: On its way")
    expect(lines[0]).toContain("Body: Order 5 shipped")
    expect(output).toMatchObject({ order: 1, notification: { channel: "email", to: ["a@x.com", "b@x.com"], subject: "On its way", body: "Order 5 shipped" } })
    expect(output.notification.id).toMatch(/^preview_[0-9a-f]{12}$/)
    expect(Number.isNaN(Date.parse(output.notification.shown_at))).toBe(false)
    expect(logs[0]).toBe("shown for a@x.com, b@x.com: On its way")
  })

  it("defaults the channel to email, labels others, and accepts a phone number or a name", async () => {
    expect((await make("show_notification", { to: "0241234567", body: "hi", channel: "sms" })).output.notification).toMatchObject({ channel: "sms", to: ["0241234567"] })
    expect(lines[0]).toContain("NOTIFICATION [SMS]")
    expect((await make("show_notification", { to: ["Ama", "Kofi"], body: "hi" })).output.notification).toMatchObject({ channel: "email", to: ["Ama", "Kofi"] })
    await make("show_notification", { to: "x", body: "hi", channel: "carrier-pigeon" })
    expect(lines[2]).toContain("NOTIFICATION [CARRIER-PIGEON]")
  })

  it("wraps a non-object input and shows extra data under the message", async () => {
    const { output } = await make("show_notification", { to: "a", body: "hi", data: { total: 5 } }, 7)
    expect(output).toMatchObject({ value: 7 })
    expect(lines[0]).toContain('Data: {\n  "total": 5\n}')
  })

  it("takes saved secrets out of what it prints and outputs", async () => {
    const { output } = await make("show_notification", { to: "a", body: "key s3cr3t" })
    expect(lines[0]).toContain("key [hidden]")
    expect(lines[0]).not.toContain("s3cr3t")
    expect(output.notification.body).toBe("key [hidden]")
  })

  it("keeps long messages to a size a run can hold", async () => {
    const { output } = await make("show_notification", { to: "a", body: "x".repeat(25_000) })
    expect(output.notification.body.length).toBeLessThan(10_100)
    expect(output.notification.body).toContain("15000 more characters")
  })

  it("needs a recipient and something to show, before and during a run", async () => {
    const node = getNode("show_notification")!
    expect(node.check!({} as any)).toHaveLength(2)
    expect(node.check!({ to: "={{ $json.email }}", body: "hi" } as any)).toEqual([])
    await expect(make("show_notification", { body: "hi" })).rejects.toThrow("to is required")
    await expect(make("show_notification", { to: "a" })).rejects.toThrow("subject or a body")
  })

  it("still prints when there is no logger", async () => {
    const spy = jest.spyOn(console, "log").mockImplementation(() => undefined)
    await make("show_notification", { to: "a", body: "hi" }, {}, { container: { resolve: () => { throw new Error("none") } } })
    expect(spy).toHaveBeenCalledWith(expect.stringContaining("Body: hi"))
    spy.mockRestore()
  })
})

describe("send_email with Show instead of sending", () => {
  const sent: any[] = []
  const notificationContainer = { resolve: (key: string) => (key === "notification" ? { createNotifications: async (p: any) => { sent.push(p); return [{ id: "n1" }] } } : { info: (line: string) => lines.push(line) }) } as any

  it("shows the message and sends nothing", async () => {
    sent.length = 0
    const { output, logs } = await make("send_email", { to: "a@x.com", subject: "Hi", text: "Hello there", preview_only: true }, { order: 1 }, { container: notificationContainer })
    expect(sent).toHaveLength(0)
    expect(lines[0]).toContain("Subject: Hi")
    expect(lines[0]).toContain("Body: Hello there")
    expect(output).toMatchObject({ order: 1, notification_id: null, previewed: true, notification: { to: ["a@x.com"], subject: "Hi" } })
    expect(logs[0]).toBe("shown, not sent, to a@x.com")
  })

  it("shows a template's id and data, and the text of an HTML body", async () => {
    sent.length = 0
    await make("send_email", { to: "a@x.com", template: "order-placed", preview_only: true }, { total: 9 }, { container: notificationContainer })
    expect(lines[0]).toContain("Template: order-placed")
    expect(lines[0]).toContain('"total": 9')
    await make("send_email", { to: "a@x.com", subject: "S", html: "<p>Hello &amp; <b>welcome</b></p><p>Bye</p>", preview_only: true }, {}, { container: notificationContainer })
    expect(lines[1]).toContain("Body: Hello & welcome\nBye")
    expect(sent).toHaveLength(0)
  })

  it("still checks the recipient, and sends for real when the switch is off", async () => {
    sent.length = 0
    await expect(make("send_email", { to: "nope", subject: "S", text: "t", preview_only: true }, {}, { container: notificationContainer })).rejects.toThrow(/not an email address/)
    const { output } = await make("send_email", { to: "a@x.com", subject: "S", text: "t", preview_only: false }, {}, { container: notificationContainer })
    expect(sent).toHaveLength(1)
    expect(output).toMatchObject({ notification_id: "n1" })
    expect(output.previewed).toBeUndefined()
  })
})

describe("helpers", () => {
  it("formats the box and tidies HTML", () => {
    expect(formatNotificationBox({ channel: "telegram", to: ["x"], subject: null, body: "b" })).toContain("✈️ NOTIFICATION [TELEGRAM]")
    expect(textOfHtml("<style>p{}</style><div>A<br>B</div>")).toBe("A\nB")
  })
})
