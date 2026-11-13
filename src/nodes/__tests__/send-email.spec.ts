import { sendEmailNode } from "../builtin/send-email"

const make = (impl?: (payload: any) => any) => {
  const calls: any[] = []
  const container = {
    resolve: (key: string) => {
      if (key !== "notification") throw new Error("not registered")
      return { createNotifications: async (p: any) => { calls.push(p); return impl ? impl(p) : p.map((_: any, i: number) => ({ id: `n${i + 1}` })) } }
    },
  } as any
  return { calls, container }
}
const run = async (parameters: any, input: unknown = { order: 1 }, container: any = make().container) =>
  sendEmailNode.execute({ parameters, input, container, trigger: { type: "manual", data: {} }, automation: { id: "a", name: "A" }, run_id: "r1" } as any)

describe("send_email", () => {
  it("sends with a template and passes the input on with the notification id", async () => {
    const { calls, container } = make()
    const out = await run({ to: "a@x.com", template: "order-placed" }, { order: 1 }, container)
    expect(calls[0]).toEqual([expect.objectContaining({ to: "a@x.com", channel: "email", template: "order-placed", data: { order: 1 }, resource_id: "r1" })])
    expect(out.output).toEqual({ order: 1, notification_id: "n1" })
  })
  it("sends one notification per recipient, accepts a comma list, and own content", async () => {
    const { calls, container } = make()
    const out = await run({ to: "a@x.com, b@x.com", subject: "Hi", text: "Hello", from: "me@x.com", channel: "feed", data: { x: 1 } }, 5, container)
    expect(calls[0]).toHaveLength(2)
    expect(calls[0][1]).toMatchObject({ to: "b@x.com", channel: "feed", from: "me@x.com", content: { subject: "Hi", text: "Hello" }, data: { x: 1 } })
    expect(out.output).toMatchObject({ value: 5, notification_ids: ["n1", "n2"] })
  })
  it("explains a missing provider, a missing module and bad input", async () => {
    const noProvider = make(() => { throw new Error("Could not find a notification provider for channel: email") })
    await expect(run({ to: "a@x.com", template: "t" }, {}, noProvider.container)).rejects.toThrow(/no notification provider is set up for the "email" channel/)
    await expect(run({ to: "a@x.com", template: "t" }, {}, { resolve: () => { throw new Error("x") } })).rejects.toThrow(/notification module is not available/)
    await expect(run({ to: "nope", template: "t" })).rejects.toThrow(/not an email address/)
    await expect(run({ to: "a@x.com" })).rejects.toThrow(/template/)
  })
  it("checks before the run", () => {
    expect(sendEmailNode.check!({} as any).length).toBe(2)
    expect(sendEmailNode.check!({ to: "bad", template: "t" } as any)[0]).toMatch(/not an email/)
    expect(sendEmailNode.check!({ to: "={{ $json.email }}", template: "t" } as any)).toEqual([])
  })
})
