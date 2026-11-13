import { respondToWebhookNode, cleanResponseHeaders } from "../nodes/builtin/respond-to-webhook"
import { replyForRun, responseOfRun } from "../webhook-response"
import { cleanTriggers } from "../triggers"

const exec = (parameters: any, input: unknown = { a: 1 }, type = "webhook") =>
  respondToWebhookNode.execute({ parameters, input, trigger: { type, data: {} }, automation: { id: "a", name: "A" }, container: {} as any } as any) as any

describe("respond_to_webhook", () => {
  it("builds the answer from status, body and headers, defaulting to its input", () => {
    expect(exec({}).output).toEqual({ status: 200, headers: {}, body: { a: 1 } })
    expect(exec({ status: 201, body: "ok", headers: { "X-Id": 5, "Content-Type": "text/plain" } }).output).toEqual({
      status: 201, headers: { "x-id": "5", "content-type": "text/plain" }, body: "ok",
    })
  })
  it("leaves out headers that are dangerous or malformed, and rejects a bad status", () => {
    expect(cleanResponseHeaders({ "Set-Cookie": "a=b", "Content-Length": "1", Connection: "x", "X-A": "1\r\nX-B: 2", "bad name": "x", "X-Ok": "y", "X-Obj": {} })).toEqual({ "x-ok": "y" })
    expect(() => exec({ status: 99 })).toThrow(/200 to 599/)
    expect(respondToWebhookNode.check!({ status: 700 } as any)).toHaveLength(1)
  })
})

describe("replying to a webhook", () => {
  const respond = { node_type: "respond_to_webhook", status: "success", output: { status: 202, headers: {}, body: "x" } }
  it("finds the answer in the node runs, in either shape of node_runs", () => {
    expect(responseOfRun({ id: "r", status: "running", node_runs: { items: [respond] } })).toEqual(respond.output)
    expect(responseOfRun({ id: "r", status: "running", node_runs: [respond] })).toEqual(respond.output)
    expect(responseOfRun({ id: "r", status: "success", node_runs: { items: [] } })).toBeNull()
  })
  it("answers, reports a failure, defaults, or gives 202 after the wait", async () => {
    const svc = (runs: any[]) => ({ retrieveAutomationRun: async () => (runs.length > 1 ? runs.shift() : runs[0]) }) as any
    const sleep = async () => {}
    expect((await replyForRun(svc([{ id: "r", status: "running", node_runs: { items: [] } }, { id: "r", status: "waiting", node_runs: { items: [respond] } }]), "r", { sleep })).body).toBe("x")
    expect(await replyForRun(svc([{ id: "r", status: "failed", error: "boom", node_runs: { items: [] } }]), "r", { sleep })).toMatchObject({ status: 500, body: { error: "boom" } })
    expect(await replyForRun(svc([{ id: "r", status: "success", node_runs: { items: [] } }]), "r", { sleep })).toMatchObject({ status: 200, body: { status: "success" } })
    expect(await replyForRun(svc([{ id: "r", status: "waiting", node_runs: { items: [] } }]), "r", { sleep, waitMs: 0 })).toMatchObject({ status: 202, body: { status: "waiting" } })
  })
  it("keeps the webhook's answer setting when triggers are cleaned", () => {
    expect(cleanTriggers([{ id: "w", type: "webhook", respond: "from_node" }])).toEqual([{ id: "w", type: "webhook", respond: "from_node" }])
    expect(cleanTriggers([{ id: "w", type: "webhook", respond: "immediately" }])).toEqual([{ id: "w", type: "webhook" }])
  })
})
