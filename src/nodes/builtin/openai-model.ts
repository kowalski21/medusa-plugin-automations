import { MedusaError } from "@medusajs/framework/utils"
import { authFor, hostAllowed } from "../../credentials"
import type { JsonSchema } from "../../discovery/schema"
import type { NodeDefinition } from "../registry"
import { AGENT_MODEL_KIND, type AgentBlock, type AgentMessage, type ModelInput, type ModelOutput } from "./ai-agent"
import { httpRequestNode, resolveAllowedHost } from "./http-request"
import { isObject } from "./list-helpers"

const DEFAULT_BASE_URL = "https://api.openai.com/v1"
const MAX_OUTPUT_TOKENS = 8192
const MODEL_TIMEOUT_MS = 120_000
const MAX_RESPONSE_CHARS = 2_000_000

const refuse = (message: string, type: string = MedusaError.Types.INVALID_DATA): never => {
  throw new MedusaError(type, `openai_model: ${message}`)
}

/** The agent's conversation (Anthropic's shape) as chat completion messages. */
export function toChatMessages(system: string, messages: AgentMessage[]) {
  const chat: Record<string, unknown>[] = system ? [{ role: "system", content: system }] : []
  for (const message of messages) {
    if (typeof message.content === "string") {
      chat.push({ role: message.role, content: message.content })
    } else if (message.role === "assistant") {
      const text = message.content.filter((block): block is Extract<AgentBlock, { type: "text" }> => block.type === "text").map((block) => block.text).join("\n")
      const calls = message.content.filter((block): block is Extract<AgentBlock, { type: "tool_use" }> => block.type === "tool_use")
        .map((block) => ({ id: block.id, type: "function", function: { name: block.name, arguments: JSON.stringify(block.input ?? {}) } }))
      chat.push({ role: "assistant", content: text || null, ...(calls.length ? { tool_calls: calls } : {}) })
    } else {
      // Each tool result is a message of its own, in the order the model asked.
      for (const block of message.content) {
        if (block.type === "tool_result") chat.push({ role: "tool", tool_call_id: block.tool_use_id, content: block.is_error ? `Error: ${block.content}` : block.content })
        else if (block.type === "text") chat.push({ role: "user", content: block.text })
      }
    }
  }
  return chat
}

const STOP_REASONS: Record<string, string> = { stop: "end_turn", tool_calls: "tool_use", function_call: "tool_use", length: "max_tokens" }

/** A chat completion as the agent's answer: text and tool calls as blocks, and a stop reason in Anthropic's words. */
export function fromChatResponse(body: any): ModelOutput {
  const choice = body?.choices?.[0]
  const message = choice?.message
  if (!isObject(message)) return refuse("the API returned an answer in an unexpected shape", MedusaError.Types.UNEXPECTED_STATE)
  const content: AgentBlock[] = []
  if (typeof message.content === "string" && message.content.trim()) content.push({ type: "text", text: message.content })
  for (const call of Array.isArray(message.tool_calls) ? message.tool_calls : []) {
    if (!isObject(call) || !isObject(call.function) || typeof call.function.name !== "string") continue
    let input: Record<string, unknown> = {}
    try {
      const parsed = JSON.parse(String(call.function.arguments || "{}"))
      if (isObject(parsed)) input = parsed
    } catch {
      // Arguments that are not JSON become an empty call, which the tool reports to the model as missing.
    }
    content.push({ type: "tool_use", id: String(call.id ?? `call_${content.length}`), name: call.function.name, input })
  }
  const reason = String(choice.finish_reason ?? "")
  return {
    content,
    // Some gateways say "stop" even when they return tool calls.
    stop_reason: content.some((block) => block.type === "tool_use") ? "tool_use" : STOP_REASONS[reason] ?? reason,
    usage: { input_tokens: Number(body.usage?.prompt_tokens) || 0, output_tokens: Number(body.usage?.completion_tokens) || 0 },
  }
}

type OpenAiParameters = { credential?: string; base_url?: string; model?: string; max_tokens?: number; temperature?: number; legacy_max_tokens?: boolean }

export const openAiModel: NodeDefinition<OpenAiParameters> = {
  type: "openai_model",
  label: "OpenAI-compatible Model",
  description: "Calls a model through the Chat Completions API, for an AI Agent. Works with OpenAI and with services and local servers that speak the same API.",
  attachmentKind: AGENT_MODEL_KIND,
  parameters: {
    type: "object",
    required: ["model"],
    properties: {
      credential: {
        ...(httpRequestNode.parameters!.properties as Record<string, JsonSchema>).credential,
        description: "Usually a Bearer token credential with your API key. Leave empty for a server that needs none. It is only sent to the host of the base URL, and only if the credential allows that host.",
      },
      base_url: { type: "string", default: DEFAULT_BASE_URL, "x-show-default": true, title: "Base URL", description: "The API root, without /chat/completions. The HTTP request node's rules apply: this server and cloud metadata addresses are refused." },
      model: { type: "string", title: "Model", description: "The model's name at that service, such as the one in its documentation." },
      max_tokens: { type: "integer", default: 1024, title: "Maximum answer tokens", description: `The most the model writes in one call. Up to ${MAX_OUTPUT_TOKENS}.` },
      temperature: { type: "number", title: "Temperature", description: "Between 0 and 2. Leave empty for the model's default." },
      legacy_max_tokens: { type: "boolean", default: false, title: "Send max_tokens", description: "Sends the limit as max_tokens, which some compatible servers expect, instead of max_completion_tokens." },
    },
  },
  check: ({ model, base_url, max_tokens, temperature }) => {
    const errors: string[] = []
    if (typeof model !== "string" || !model.trim()) errors.push("parameters.model is required")
    if (typeof base_url === "string" && !base_url.startsWith("=")) {
      try {
        const url = new URL(base_url)
        if (url.protocol !== "http:" && url.protocol !== "https:") errors.push("parameters.base_url: use http or https")
        else if (url.username || url.password) errors.push("parameters.base_url: put credentials in a credential, not in the URL")
      } catch {
        errors.push("parameters.base_url: is not a valid URL")
      }
    }
    if (typeof max_tokens === "number" && (!Number.isInteger(max_tokens) || max_tokens < 1 || max_tokens > MAX_OUTPUT_TOKENS)) errors.push(`parameters.max_tokens: use a whole number from 1 to ${MAX_OUTPUT_TOKENS}`)
    if (typeof temperature === "number" && (temperature < 0 || temperature > 2)) errors.push("parameters.temperature: use a number from 0 to 2")
    return errors
  },
  execute: async ({ parameters, input, credentials, container, signal }) => {
    const { system, messages, tools } = input as ModelInput
    if (!Array.isArray(messages) || !messages.length) return refuse("needs the messages of an agent")
    const model = parameters.model?.trim()
    if (!model) return refuse("a model is required")
    const maxTokens = parameters.max_tokens ?? 1024
    if (!Number.isInteger(maxTokens) || maxTokens < 1 || maxTokens > MAX_OUTPUT_TOKENS) return refuse(`maximum answer tokens must be a whole number from 1 to ${MAX_OUTPUT_TOKENS}`)
    let base: URL
    try { base = new URL((parameters.base_url?.trim() || DEFAULT_BASE_URL).replace(/\/+$/, "")) } catch { return refuse("the base URL is not valid") }
    if (base.protocol !== "http:" && base.protocol !== "https:") return refuse("the base URL must use http or https")
    const url = new URL(`${base.origin}${base.pathname.replace(/\/$/, "")}/chat/completions`)

    let auth: ReturnType<typeof authFor> | undefined
    if (parameters.credential) {
      if (!credentials) return refuse("a credential is not available here", MedusaError.Types.NOT_ALLOWED)
      const credential = await credentials.get(String(parameters.credential))
      if (!hostAllowed(credential, url.hostname)) {
        return refuse(`credential "${credential.name}" may only be sent to ${credential.allowed_hosts.join(", ")}, not to ${url.hostname}`, MedusaError.Types.NOT_ALLOWED)
      }
      auth = authFor(credential)
      for (const [key, value] of Object.entries(auth.query)) url.searchParams.set(key, value)
    }
    await resolveAllowedHost(url.hostname, Number(url.port) || (url.protocol === "https:" ? 443 : 80), container, "openai_model")

    const response = await fetch(url, {
      method: "POST",
      headers: { ...(auth?.headers ?? {}), "content-type": "application/json" },
      body: JSON.stringify({
        model, messages: toChatMessages(system, messages), [parameters.legacy_max_tokens ? "max_tokens" : "max_completion_tokens"]: maxTokens,
        ...(tools?.length ? { tools: tools.map((tool) => ({ type: "function", function: { name: tool.name, description: tool.description, parameters: tool.input_schema } })) } : {}),
        ...(typeof parameters.temperature === "number" ? { temperature: parameters.temperature } : {}),
      }),
      redirect: "manual",
      signal: signal ? AbortSignal.any([AbortSignal.timeout(MODEL_TIMEOUT_MS), signal]) : AbortSignal.timeout(MODEL_TIMEOUT_MS),
    })
    const raw = (await response.text()).slice(0, MAX_RESPONSE_CHARS)
    let body: any
    try { body = JSON.parse(raw) } catch { body = undefined }
    if (!response.ok) {
      const detail = typeof body?.error?.message === "string" ? body.error.message : raw.slice(0, 200)
      return refuse(`the API answered ${response.status}: ${detail}`, MedusaError.Types.UNEXPECTED_STATE)
    }
    return { output: fromChatResponse(body) }
  },
}
