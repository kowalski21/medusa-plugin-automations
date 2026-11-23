import { ContainerRegistrationKeys, MedusaError } from "@medusajs/framework/utils"
import type { JsonSchema } from "../../discovery/schema"
import type { NodeDefinition } from "../registry"
import { AGENT_TOOL_KIND, type ToolDescription, type ToolResult } from "./ai-agent"
import { httpRequestNode } from "./http-request"
import { isObject } from "./list-helpers"

/** What a tool may hand back to the model. A larger answer is refused, never cut short, so the model asks for less. */
export const MAX_RESULT_CHARS = 20_000
const FIELD = /^[A-Za-z0-9_]+(\.([A-Za-z0-9_]+|\*))*$/

const fail = (text: string): { output: ToolResult } => ({ output: { text, is_error: true } })
const done = (value: unknown): { output: ToolResult } => {
  const text = typeof value === "string" ? value : JSON.stringify(value)
  return text.length > MAX_RESULT_CHARS ? fail(`The result is ${text.length} characters, over the limit of ${MAX_RESULT_CHARS}. Ask for fewer records or fewer fields.`) : { output: { text } }
}
const refuse = (message: string): never => {
  throw new MedusaError(MedusaError.Types.INVALID_DATA, message)
}

const toolInput = (input: unknown) => {
  if (!isObject(input) || (input.action !== "describe" && input.action !== "call")) return refuse("an agent tool is called by an AI Agent")
  return input as { action: "describe" | "call"; arguments?: unknown }
}

/** `items.*` allows `items.title` and `items.variant.sku`; a plain name allows only itself. */
export const fieldAllowed = (allowed: string[], field: string) =>
  FIELD.test(field) && allowed.some((pattern) => pattern === field || (pattern.endsWith(".*") && field.startsWith(pattern.slice(0, -1))))

/** Every key of a filter must be an allowed field, so a filter cannot be used to probe data the agent may not read. */
function filterProblem(allowed: string[], filters: unknown): string | undefined {
  if (!isObject(filters)) return "filters must be an object"
  for (const [key, value] of Object.entries(filters)) {
    if (key === "$and" || key === "$or") {
      if (!Array.isArray(value)) return `${key} must be a list of filters`
      for (const nested of value) {
        const problem = filterProblem(allowed, nested)
        if (problem) return problem
      }
    } else if (key.startsWith("$") || !fieldAllowed(allowed, key)) {
      return `filtering by "${key}" is not allowed`
    }
  }
  return undefined
}

type QueryToolParameters = { description?: string; entities?: string[]; fields?: string[]; max_rows?: number }
const DEFAULT_ROWS = 20
const MAX_ROWS = 100

const listOf = (value: unknown) => (Array.isArray(value) ? value.map((entry) => String(entry).trim()).filter(Boolean) : [])

export const agentQueryTool: NodeDefinition<QueryToolParameters> = {
  type: "agent_query_tool",
  label: "Query Data Tool",
  description: "Lets an AI Agent read records with Medusa's Query, only from the entities and fields you list.",
  attachmentKind: AGENT_TOOL_KIND,
  parameters: {
    type: "object",
    required: ["entities", "fields"],
    properties: {
      description: { type: "string", title: "What it is for", description: "Told to the model, such as: Looks up orders and their items." },
      entities: { type: "array", items: { type: "string" }, title: "Entities", description: "The Query entities the agent may read, such as order or product." },
      fields: { type: "array", items: { type: "string" }, title: "Allowed fields", description: "The fields the agent may read and filter by, such as id, status, total or items.*. A name ending in .* allows everything below it, so items.* includes items.variant.title. Anything else is refused, so list only what the task needs: what the agent reads is sent to the model provider." },
      max_rows: { type: "integer", default: DEFAULT_ROWS, title: "Maximum rows per call", description: `Up to ${MAX_ROWS}.` },
    },
  },
  check: ({ entities, fields, max_rows }) => {
    const errors: string[] = []
    if (Array.isArray(entities) && !listOf(entities).length) errors.push("parameters.entities: list at least one entity")
    if (Array.isArray(fields)) {
      if (!listOf(fields).length) errors.push("parameters.fields: list at least one field")
      for (const field of listOf(fields)) if (!FIELD.test(field)) errors.push(`parameters.fields: "${field}" is not a field name; use names such as id or items.*, not a bare *`)
    }
    if (typeof max_rows === "number" && (!Number.isInteger(max_rows) || max_rows < 1 || max_rows > MAX_ROWS)) errors.push(`parameters.max_rows: use a whole number from 1 to ${MAX_ROWS}`)
    return errors
  },
  execute: async ({ parameters, input, container }) => {
    const entities = listOf(parameters.entities)
    const allowed = listOf(parameters.fields)
    const maxRows = parameters.max_rows ?? DEFAULT_ROWS
    if (!entities.length || !allowed.length) return refuse("query tool: list the entities and fields the agent may read")
    if (!Number.isInteger(maxRows) || maxRows < 1 || maxRows > MAX_ROWS) return refuse(`query tool: maximum rows must be a whole number from 1 to ${MAX_ROWS}`)
    const request = toolInput(input)

    if (request.action === "describe") {
      return {
        output: {
          description: `${parameters.description?.trim() || "Reads records from the store."} Entities: ${entities.join(", ")}. Fields you may use: ${allowed.join(", ")}. Returns at most ${maxRows} records.`,
          input_schema: {
            type: "object", required: ["entity", "fields"],
            properties: {
              entity: { type: "string", enum: entities },
              fields: { type: "array", items: { type: "string" }, description: "Fields to return, such as id or items.title." },
              filters: { type: "object", description: "For example { \"status\": \"pending\" }, using only the fields you may use." },
              limit: { type: "integer", minimum: 1, maximum: maxRows },
              skip: { type: "integer", minimum: 0 },
            },
          },
        } satisfies ToolDescription,
      }
    }

    const args = isObject(request.arguments) ? request.arguments : {}
    if (typeof args.entity !== "string" || !entities.includes(args.entity)) return fail(`entity must be one of: ${entities.join(", ")}`)
    const fields = Array.isArray(args.fields) ? args.fields.map(String) : []
    if (!fields.length) return fail("fields must list at least one field")
    const denied = fields.find((field) => !fieldAllowed(allowed, field))
    if (denied) return fail(`the field "${denied}" is not allowed. Allowed: ${allowed.join(", ")}`)
    const problem = args.filters === undefined ? undefined : filterProblem(allowed, args.filters)
    if (problem) return fail(problem)
    const take = Math.min(Math.max(Math.trunc(Number(args.limit)) || maxRows, 1), maxRows)
    const skip = Math.max(Math.trunc(Number(args.skip)) || 0, 0)

    const query = container.resolve(ContainerRegistrationKeys.QUERY)
    try {
      const { data, metadata } = await query.graph({ entity: args.entity, fields, filters: (args.filters as Record<string, unknown>) ?? {}, pagination: { take, skip } } as any)
      return done({ records: data, count: metadata?.count ?? data.length })
    } catch (error) {
      return fail(`the query failed: ${(error as Error)?.message ?? String(error)}`)
    }
  },
}

type HttpToolParameters = { description?: string; base_url?: string; credential?: string }

/** The address a path below the base URL leads to, only if it stays on the base URL's host and below its path. */
export function resolveToolUrl(baseUrl: string, path: unknown, query: unknown): URL | string {
  if (typeof path !== "string" || !path.startsWith("/") || path.startsWith("//") || /[\\@]/.test(path.split("?")[0])) return "path must start with a single / and stay on the service"
  let base: URL
  try { base = new URL(baseUrl) } catch { return "the base URL is not valid" }
  const root = base.pathname.replace(/\/$/, "")
  const url = new URL(`${base.origin}${root}${path}`)
  if (url.origin !== base.origin || !(url.pathname === root || url.pathname.startsWith(`${root}/`))) return `path must stay below ${base.origin}${root || "/"}`
  if (isObject(query)) for (const [key, value] of Object.entries(query)) url.searchParams.set(key, String(value))
  return url
}

export const agentHttpTool: NodeDefinition<HttpToolParameters> = {
  type: "agent_http_tool",
  label: "HTTP GET Tool",
  description: "Lets an AI Agent read from one web service. It sends GET requests only, to the base URL you set.",
  attachmentKind: AGENT_TOOL_KIND,
  parameters: {
    type: "object",
    required: ["base_url"],
    properties: {
      description: { type: "string", title: "What it is for", description: "Told to the model, such as: Looks up shipping rates. Paths: /rates?country=de." },
      base_url: { type: "string", title: "Base URL", description: "The agent chooses a path and query below this address, never another host. The same rules as the HTTP request node apply: this server and cloud metadata addresses are refused." },
      credential: (httpRequestNode.parameters!.properties as Record<string, JsonSchema>).credential,
    },
  },
  check: ({ base_url }) => {
    if (typeof base_url !== "string" || base_url.startsWith("=")) return base_url === undefined ? ["parameters.base_url is required"] : []
    try {
      const url = new URL(base_url)
      return url.protocol === "http:" || url.protocol === "https:" ? (url.username || url.password ? ["parameters.base_url: put credentials in a credential, not in the URL"] : []) : ["parameters.base_url: use http or https"]
    } catch {
      return ["parameters.base_url: is not a valid URL"]
    }
  },
  execute: async (args) => {
    const { parameters, input } = args
    if (typeof parameters.base_url !== "string" || !parameters.base_url.trim()) return refuse("HTTP tool: base URL is required")
    const request = toolInput(input)
    if (request.action === "describe") {
      return {
        output: {
          description: `${parameters.description?.trim() || "Reads from a web service."} Sends GET requests below ${parameters.base_url.trim()}; give a path and optional query.`,
          input_schema: {
            type: "object", required: ["path"],
            properties: {
              path: { type: "string", description: "Starts with /, below the base URL, such as /rates." },
              query: { type: "object", additionalProperties: { type: ["string", "number", "boolean"] } },
            },
          },
        } satisfies ToolDescription,
      }
    }
    const callArgs = isObject(request.arguments) ? request.arguments : {}
    const url = resolveToolUrl(parameters.base_url.trim(), callArgs.path, callArgs.query)
    if (typeof url === "string") return fail(url)
    try {
      const response = await httpRequestNode.execute({
        ...args, parameters: { url: url.toString(), method: "GET", credential: parameters.credential, fail_on_error_status: false },
      })
      const { status, body } = response.output as { status: number; body: unknown }
      const result = done({ status, body })
      return status >= 400 ? { output: { ...result.output, is_error: true } } : result
    } catch (error) {
      return fail(`the request failed: ${(error as Error)?.message ?? String(error)}`)
    }
  },
}
