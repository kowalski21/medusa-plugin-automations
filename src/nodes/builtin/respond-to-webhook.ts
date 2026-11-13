import { MedusaError } from "@medusajs/framework/utils"
import { NodeDefinition } from "../registry"

type RespondParameters = {
  status?: number
  body?: unknown
  headers?: Record<string, unknown>
}

/** Headers the automation may not set: they would break the connection or act on the caller's browser. */
export const BLOCKED_RESPONSE_HEADERS = new Set([
  "set-cookie",
  "set-cookie2",
  "content-length",
  "transfer-encoding",
  "connection",
  "content-encoding",
  "keep-alive",
  "upgrade",
  "trailer",
  "te",
])

export type WebhookResponse = { status: number; headers: Record<string, string>; body: unknown }

export function cleanResponseHeaders(headers: unknown): Record<string, string> {
  const out: Record<string, string> = {}
  if (!headers || typeof headers !== "object" || Array.isArray(headers)) return out
  for (const [name, value] of Object.entries(headers)) {
    const key = name.trim().toLowerCase()
    if (!/^[a-z0-9!#$%&'*+.^_`|~-]+$/.test(key) || BLOCKED_RESPONSE_HEADERS.has(key)) continue
    if (value === null || value === undefined || typeof value === "object") continue
    const text = String(value)
    if (/[\r\n]/.test(text)) continue
    out[key] = text
  }
  return out
}

/**
 * Sets what the caller of a webhook gets back. It works with a webhook trigger whose
 * answer is set to "From a Respond to webhook node"; elsewhere it only records what it
 * would have sent. The first one that runs decides the answer.
 */
export const respondToWebhookNode: NodeDefinition<RespondParameters> = {
  type: "respond_to_webhook",
  label: "Respond to webhook",
  description:
    "Sets the answer the caller of the webhook trigger gets: a status, a body and headers. The trigger's answer must be set to wait for this node. The automation can go on after it.",
  parameters: {
    type: "object",
    properties: {
      status: { type: "number", description: "The HTTP status. Defaults to 200." },
      body: { description: "The body: text, or anything that can be written as JSON. Defaults to the data this node received." },
      headers: { type: "object", description: "Headers to send. Cookies and headers that change the connection are left out." },
    },
  },
  check: ({ status }) =>
    typeof status === "number" && !(Number.isInteger(status) && status >= 200 && status <= 599)
      ? ["parameters.status: use a status from 200 to 599"]
      : [],
  execute: ({ parameters, input, trigger }) => {
    const status = parameters.status === undefined || parameters.status === (null as any) || (parameters.status as unknown) === "" ? 200 : Number(parameters.status)
    if (!Number.isInteger(status) || status < 200 || status > 599) {
      throw new MedusaError(MedusaError.Types.INVALID_DATA, "respond_to_webhook: status must be a whole number from 200 to 599")
    }
    const response: WebhookResponse = {
      status,
      headers: cleanResponseHeaders(parameters.headers),
      body: parameters.body === undefined ? input : parameters.body,
    }
    return {
      output: response,
      logs: [trigger.type === "webhook" ? `answers the webhook with ${status}` : `would answer a webhook with ${status} (this run was not started by one)`],
    }
  },
}
