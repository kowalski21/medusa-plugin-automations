import { lookup } from "node:dns/promises"
import { BlockList, isIP } from "node:net"
import { MedusaError } from "@medusajs/framework/utils"
import { authFor, hostAllowed } from "../../credentials"
import { NodeDefinition } from "../registry"

type HttpRequestParameters = {
  url?: string
  method?: string
  /** The name of a stored credential to authenticate with. */
  credential?: string
  headers?: Record<string, string>
  query?: Record<string, string | number | boolean>
  /** Objects are sent as JSON; strings are sent as-is. */
  body?: unknown
  timeout_ms?: number
  /** Fail the node on a non-2xx response. Defaults to true. */
  fail_on_error_status?: boolean
}

const MAX_RESPONSE_BYTES = 1_000_000
const DEFAULT_TIMEOUT_MS = 15_000
const MAX_TIMEOUT_MS = 60_000

/**
 * Addresses an automation must not reach: loopback, private ranges,
 * link-local (which includes cloud metadata endpoints) and unique-local IPv6.
 */
const internalAddresses = new BlockList()
internalAddresses.addSubnet("0.0.0.0", 8)
internalAddresses.addSubnet("10.0.0.0", 8)
internalAddresses.addSubnet("100.64.0.0", 10)
internalAddresses.addSubnet("127.0.0.0", 8)
internalAddresses.addSubnet("169.254.0.0", 16)
internalAddresses.addSubnet("172.16.0.0", 12)
internalAddresses.addSubnet("192.168.0.0", 16)
internalAddresses.addAddress("::", "ipv6")
internalAddresses.addAddress("::1", "ipv6")
internalAddresses.addSubnet("fc00::", 7, "ipv6")
internalAddresses.addSubnet("fe80::", 10, "ipv6")

export function isInternalAddress(address: string): boolean {
  const family = isIP(address)
  if (family === 0) {
    return true
  }
  return internalAddresses.check(address, family === 6 ? "ipv6" : "ipv4")
}

/**
 * Rejects URLs that point at the server's own network. The hostname is
 * resolved here and again by `fetch`, so a DNS record that changes between
 * the two lookups can still get through; run the server with an egress
 * firewall if automations are edited by people you do not fully trust.
 */
async function assertPublicUrl(url: URL): Promise<void> {
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      "http_request: only http and https URLs are supported"
    )
  }

  const hostname = url.hostname.replace(/^\[|\]$/g, "")
  const addresses = isIP(hostname)
    ? [hostname]
    : (await lookup(hostname, { all: true })).map((entry) => entry.address)

  if (!addresses.length || addresses.some(isInternalAddress)) {
    throw new MedusaError(
      MedusaError.Types.NOT_ALLOWED,
      `http_request: requests to ${url.hostname} are not allowed`
    )
  }
}

async function readBody(response: Response): Promise<string> {
  const reader = response.body?.getReader()
  if (!reader) {
    return ""
  }

  const chunks: Uint8Array[] = []
  let size = 0

  for (;;) {
    const { done, value } = await reader.read()
    if (done) {
      break
    }
    size += value.byteLength
    if (size > MAX_RESPONSE_BYTES) {
      await reader.cancel()
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        `http_request: the response is larger than ${MAX_RESPONSE_BYTES} bytes`
      )
    }
    chunks.push(value)
  }

  return Buffer.concat(chunks).toString("utf8")
}

export const httpRequestNode: NodeDefinition<HttpRequestParameters> = {
  type: "http_request",
  label: "HTTP request",
  description: "Calls an external HTTP API and outputs the response.",
  parameters: {
    type: "object",
    required: ["url"],
    properties: {
      url: { type: "string", description: "http or https; addresses inside your network are refused." },
      method: { enum: ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD"], description: "Defaults to GET." },
      credential: { type: "string", "x-credential": true, description: "The name of a stored credential (Automations > More > Credentials). Its login is added to the request, and it is only sent to the hosts the credential allows." },
      headers: { type: "object", additionalProperties: { type: "string" } },
      query: {
        type: "object",
        additionalProperties: { type: ["string", "number", "boolean"] },
        description: "Added to the URL.",
      },
      body: { description: "Objects are sent as JSON; strings as they are. Not for GET or HEAD." },
      timeout_ms: { type: "number", description: "Up to 60000; defaults to 15000." },
      fail_on_error_status: { type: "boolean", description: "Fail the node on a non-2xx response. Defaults to true." },
    },
  },
  execute: async ({ parameters, signal, credentials }) => {
    if (!parameters.url || typeof parameters.url !== "string") {
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        "http_request: url is required"
      )
    }

    let url: URL
    try {
      url = new URL(parameters.url)
    } catch {
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        "http_request: url is not a valid URL"
      )
    }

    for (const [key, value] of Object.entries(parameters.query ?? {})) {
      url.searchParams.set(key, String(value))
    }

    let auth: ReturnType<typeof authFor> | undefined
    if (parameters.credential) {
      if (!credentials) throw new MedusaError(MedusaError.Types.NOT_ALLOWED, "http_request: credentials are not available here")
      const credential = await credentials.get(String(parameters.credential))
      if (!hostAllowed(credential, url.hostname)) {
        throw new MedusaError(
          MedusaError.Types.NOT_ALLOWED,
          `http_request: credential "${credential.name}" may only be sent to ${credential.allowed_hosts.join(", ")}, not to ${url.hostname}`
        )
      }
      auth = authFor(credential)
      for (const [key, value] of Object.entries(auth.query)) url.searchParams.set(key, value)
    }

    await assertPublicUrl(url)

    const method = (parameters.method ?? "GET").toUpperCase()
    const headers = new Headers(parameters.headers ?? {})
    // the credential wins over a header typed into the node
    for (const [key, value] of Object.entries(auth?.headers ?? {})) headers.set(key, value)
    let body: string | undefined

    if (parameters.body !== undefined && method !== "GET" && method !== "HEAD") {
      if (typeof parameters.body === "string") {
        body = parameters.body
      } else {
        body = JSON.stringify(parameters.body)
        if (!headers.has("content-type")) {
          headers.set("content-type", "application/json")
        }
      }
    }

    const timeout = Math.min(
      Math.max(Number(parameters.timeout_ms) || DEFAULT_TIMEOUT_MS, 1),
      MAX_TIMEOUT_MS
    )

    const response = await fetch(url, {
      method,
      headers,
      body,
      // A redirect could point at an internal address; it is returned to the
      // automation as a 3xx response instead of being followed.
      redirect: "manual",
      signal: signal ? AbortSignal.any([AbortSignal.timeout(timeout), signal]) : AbortSignal.timeout(timeout),
    })

    const text = await readBody(response)
    let data: unknown = text

    if (response.headers.get("content-type")?.includes("json")) {
      try {
        data = JSON.parse(text)
      } catch {
        // keep the raw text
      }
    }

    if (!response.ok && parameters.fail_on_error_status !== false) {
      throw new MedusaError(
        MedusaError.Types.UNEXPECTED_STATE,
        `http_request: ${method} ${url.origin}${url.pathname} responded with ${response.status}`
      )
    }

    return {
      output: {
        status: response.status,
        headers: Object.fromEntries(response.headers.entries()),
        body: data,
      },
    }
  },
}
