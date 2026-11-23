import { lookup } from "node:dns/promises"
import { BlockList, isIP } from "node:net"
import { networkInterfaces } from "node:os"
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
 * Addresses an automation can never reach: link-local, which includes cloud metadata endpoints
 * (169.254.169.254) and carries credentials for the machine, and unspecified/malformed addresses.
 */
const neverAllowed = new BlockList()
neverAllowed.addSubnet("169.254.0.0", 16)
neverAllowed.addSubnet("fe80::", 10, "ipv6")

/** Addresses that lead back to the machine this server runs on. */
const loopback = new BlockList()
loopback.addSubnet("0.0.0.0", 8)
loopback.addSubnet("127.0.0.0", 8)
loopback.addAddress("::", "ipv6")
loopback.addAddress("::1", "ipv6")

/** `::ffff:10.0.0.1` is the IPv4 address 10.0.0.1. */
const plain = (address: string) => address.replace(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i, "$1")

const check = (list: BlockList, address: string) => {
  const family = isIP(plain(address))
  return family !== 0 && list.check(plain(address), family === 6 ? "ipv6" : "ipv4")
}

/** True for an address that can never be called, and for text that is not an address at all. */
export function isForbiddenAddress(address: string): boolean {
  return isIP(plain(address)) === 0 || check(neverAllowed, address)
}

/** True for an address of this machine: loopback, or one of its network interfaces. */
export function isOwnAddress(address: string): boolean {
  if (check(loopback, address)) return true
  const wanted = plain(address).toLowerCase()
  return Object.values(networkInterfaces()).some((list) => list?.some((entry) => entry.address.toLowerCase() === wanted))
}

const DEFAULT_PORTS: Record<string, number> = { "http:": 80, "https:": 443 }
const portOf = (url: URL) => Number(url.port) || DEFAULT_PORTS[url.protocol]

/**
 * The places this server answers: its own port on this machine, and the public addresses it is
 * known by (the admin backend URL, `MEDUSA_BACKEND_URL`, and `AUTOMATIONS_SELF_URLS`, a comma list of URLs).
 */
function selfEndpoints(container?: { resolve(key: string): any }): { ports: Set<number>; urls: URL[] } {
  const ports = new Set<number>([Number(process.env.PORT) || 9000])
  const urls: URL[] = []
  const add = (value: unknown) => {
    if (typeof value !== "string" || !value.trim()) return
    try { urls.push(new URL(value.trim())) } catch { /* not a URL */ }
  }
  add(process.env.MEDUSA_BACKEND_URL)
  for (const value of (process.env.AUTOMATIONS_SELF_URLS ?? "").split(",")) add(value)
  try { add(container?.resolve("configModule")?.admin?.backendUrl) } catch { /* no config module here */ }
  return { ports, urls }
}

/**
 * Lets an automation call other services, on this machine and in its network, but not this server
 * itself (its admin and store APIs would then answer with the server's own power), and never a
 * metadata endpoint. The hostname is resolved here and again by `fetch`, so a DNS record that
 * changes between the two lookups can still get through; run the server with an egress firewall
 * if automations are edited by people you do not fully trust.
 */
async function assertAllowedUrl(url: URL, container?: { resolve(key: string): any }): Promise<void> {
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      "http_request: only http and https URLs are supported"
    )
  }
  await resolveAllowedHost(url.hostname, portOf(url), container, "http_request")
}

/**
 * The rules above for any host and port, returning the addresses the name resolves to, so a caller that is
 * not `fetch` can connect to one of them and not look the name up a second time.
 */
export async function resolveAllowedHost(
  host: string, port: number, container: { resolve(key: string): any } | undefined, label: string
): Promise<string[]> {
  const self = selfEndpoints(container)
  const refuseSelf = () => {
    throw new MedusaError(MedusaError.Types.NOT_ALLOWED, `${label}: ${host}:${port} is this server; automations cannot call it`)
  }
  // a name this server is known by is refused without asking DNS about it
  if (self.urls.some((own) => own.hostname.toLowerCase() === host.toLowerCase() && portOf(own) === port)) refuseSelf()

  const hostname = host.replace(/^\[|\]$/g, "")
  const addresses = isIP(hostname)
    ? [hostname]
    : (await lookup(hostname, { all: true })).map((entry) => entry.address)

  if (!addresses.length || addresses.some(isForbiddenAddress)) {
    throw new MedusaError(
      MedusaError.Types.NOT_ALLOWED,
      `${label}: requests to ${host} are not allowed`
    )
  }

  if (self.ports.has(port) && addresses.some(isOwnAddress)) refuseSelf()
  return addresses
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
      url: { type: "string", description: "http or https. Other services on this machine or network can be called; this server itself and cloud metadata addresses cannot." },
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
  execute: async ({ parameters, signal, credentials, container }) => {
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

    await assertAllowedUrl(url, container)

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
