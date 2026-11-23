import "../index"
import { createServer, type IncomingMessage, type Server } from "node:http"
import type { AddressInfo } from "node:net"
import { fromChatResponse, toChatMessages } from "../builtin/openai-model"
import { getNode } from "../registry"

const base = { trigger: { type: "manual", data: null }, automation: { id: "a", name: "A" } }

describe("chat message translation", () => {
  it("turns the agent's conversation into chat messages, one tool message per result", () => {
    const chat = toChatMessages("Be brief", [
      { role: "user", content: "Count" },
      { role: "assistant", content: [{ type: "text", text: "Looking" }, { type: "tool_use", id: "t1", name: "Orders", input: { q: 1 } }, { type: "tool_use", id: "t2", name: "Rates", input: {} }] },
      { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: "[1]" }, { type: "tool_result", tool_use_id: "t2", content: "no", is_error: true }] },
      { role: "assistant", content: [{ type: "tool_use", id: "t3", name: "Orders", input: {} }] },
    ])
    expect(chat).toEqual([
      { role: "system", content: "Be brief" },
      { role: "user", content: "Count" },
      { role: "assistant", content: "Looking", tool_calls: [
        { id: "t1", type: "function", function: { name: "Orders", arguments: '{"q":1}' } }, { id: "t2", type: "function", function: { name: "Rates", arguments: "{}" } },
      ] },
      { role: "tool", tool_call_id: "t1", content: "[1]" },
      { role: "tool", tool_call_id: "t2", content: "Error: no" },
      { role: "assistant", content: null, tool_calls: [{ id: "t3", type: "function", function: { name: "Orders", arguments: "{}" } }] },
    ])
    expect(toChatMessages("", [{ role: "user", content: "x" }])).toEqual([{ role: "user", content: "x" }])
  })
  it("reads an answer with text, tool calls, a length cut-off, and arguments that are not JSON", () => {
    expect(fromChatResponse({ choices: [{ finish_reason: "stop", message: { content: "Hi" } }], usage: { prompt_tokens: 5, completion_tokens: 2 } }))
      .toEqual({ content: [{ type: "text", text: "Hi" }], stop_reason: "end_turn", usage: { input_tokens: 5, output_tokens: 2 } })
    const calls = fromChatResponse({ choices: [{ finish_reason: "stop", message: { content: null, tool_calls: [
      { id: "c1", type: "function", function: { name: "Orders", arguments: '{"entity":"order"}' } },
      { id: "c2", type: "function", function: { name: "Orders", arguments: "{not json" } },
      { type: "function" },
    ] } }] })
    expect(calls.stop_reason).toBe("tool_use")
    expect(calls.content).toEqual([{ type: "tool_use", id: "c1", name: "Orders", input: { entity: "order" } }, { type: "tool_use", id: "c2", name: "Orders", input: {} }])
    expect(fromChatResponse({ choices: [{ finish_reason: "length", message: { content: "Half" } }] }).stop_reason).toBe("max_tokens")
    expect(() => fromChatResponse({ choices: [] })).toThrow("unexpected shape")
  })
})

describe("openai_model", () => {
  let server: Server
  let seen: { url?: string; headers: IncomingMessage["headers"]; body: any }[]
  let respond: (body: any) => { status: number; json: unknown }
  beforeEach(async () => {
    seen = []
    respond = () => ({ status: 200, json: { choices: [{ finish_reason: "stop", message: { content: "Hi" } }], usage: { prompt_tokens: 7, completion_tokens: 1 } } })
    server = createServer((req, res) => {
      let raw = ""
      req.on("data", (chunk) => { raw += chunk })
      req.on("end", () => {
        const body = JSON.parse(raw)
        seen.push({ url: req.url, headers: req.headers, body })
        const { status, json } = respond(body)
        res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(json))
      })
    })
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  })
  afterEach(() => new Promise<void>((resolve) => { server.close(() => resolve()) }))

  const url = () => `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1/`
  const credentials = (over: Record<string, unknown> = {}) => ({ get: async () => ({ id: "c", name: "Key", type: "bearer", allowed_hosts: [], values: { token: "sk-local-1" }, ...over }) }) as any
  const call = (parameters: Record<string, unknown> = {}, creds: any = credentials(), input: any = { system: "S", messages: [{ role: "user", content: "hi" }], tools: [] }) =>
    getNode("openai_model")!.execute({ parameters: { model: "m1", base_url: url(), credential: "Key", ...parameters }, input, credentials: creds, container: { resolve: () => undefined }, ...base } as any) as Promise<any>

  it("posts to chat/completions with the bearer key and returns the normalized answer", async () => {
    const tools = [{ name: "Orders", description: "d", input_schema: { type: "object", properties: {} } }]
    const result = await call({ max_tokens: 300, temperature: 0.5 }, credentials(), { system: "S", messages: [{ role: "user", content: "hi" }], tools })
    expect(seen[0].url).toBe("/v1/chat/completions")
    expect(seen[0].headers.authorization).toBe("Bearer sk-local-1")
    expect(seen[0].body).toEqual({
      model: "m1", messages: [{ role: "system", content: "S" }, { role: "user", content: "hi" }], max_completion_tokens: 300, temperature: 0.5,
      tools: [{ type: "function", function: { name: "Orders", description: "d", parameters: { type: "object", properties: {} } } }],
    })
    expect(result.output).toEqual({ content: [{ type: "text", text: "Hi" }], stop_reason: "end_turn", usage: { input_tokens: 7, output_tokens: 1 } })
  })
  it("sends max_tokens when asked, and needs no credential for a server without one", async () => {
    await call({ legacy_max_tokens: true, credential: undefined }, undefined)
    expect(seen[0].body.max_tokens).toBe(1024)
    expect(seen[0].body.max_completion_tokens).toBeUndefined()
    expect(seen[0].headers.authorization).toBeUndefined()
    expect("tools" in seen[0].body).toBe(false)
  })
  it("reports the API's error message", async () => {
    respond = () => ({ status: 401, json: { error: { message: "Incorrect API key" } } })
    await expect(call()).rejects.toThrow("answered 401: Incorrect API key")
  })
  it("sends nothing when the credential may not go to that host, or the address is never allowed", async () => {
    await expect(call({}, credentials({ allowed_hosts: ["api.openai.com"] }))).rejects.toThrow("may only be sent to api.openai.com")
    await expect(call({ base_url: "http://169.254.169.254/v1", credential: undefined })).rejects.toThrow("not allowed")
    await expect(call({ base_url: "ftp://x/v1", credential: undefined })).rejects.toThrow("http or https")
    await expect(call({ max_tokens: 99999 })).rejects.toThrow("maximum answer tokens")
    expect(seen).toEqual([])
  })
  it("validates its settings", () => {
    const check = getNode("openai_model")!.check!
    expect(check({})).toEqual(["parameters.model is required"])
    expect(check({ model: "m", base_url: "ftp://x", max_tokens: 0, temperature: 3 })).toHaveLength(3)
    expect(check({ model: "m", base_url: "https://u:p@x.com" })[0]).toContain("credential")
    expect(check({ model: "m", base_url: "=$trigger.data.url", temperature: 1 })).toEqual([])
  })
})
