import { ContainerRegistrationKeys, MedusaError } from "@medusajs/framework/utils"
import type { NodeDefinition } from "../registry"

type PostgresQueryParameters = {
  query?: string
  bindings?: unknown[]
  timeout_ms?: number
  max_rows?: number
}

const DEFAULT_TIMEOUT_MS = 30_000
const MAX_TIMEOUT_MS = 60_000
const DEFAULT_MAX_ROWS = 1_000
const MAX_ROWS = 10_000
const MAX_QUERY_LENGTH = 100_000

export const postgresQueryNode: NodeDefinition<PostgresQueryParameters> = {
  type: "postgres_query",
  label: "PostgreSQL query",
  description: "Runs parameterized SQL through Medusa's existing PostgreSQL connection.",
  parameters: {
    type: "object",
    required: ["query"],
    properties: {
      query: {
        type: "string",
        "x-sql": true,
        description: "SQL to execute. Use ? placeholders for values supplied in Bindings.",
      },
      bindings: {
        type: "array",
        items: {},
        description: "Values bound to ? placeholders in order. Expressions are supported.",
      },
      timeout_ms: {
        type: "number",
        description: `Query timeout in milliseconds. Defaults to ${DEFAULT_TIMEOUT_MS}; maximum ${MAX_TIMEOUT_MS}.`,
      },
      max_rows: {
        type: "number",
        description: `Maximum rows returned to the next node. Defaults to ${DEFAULT_MAX_ROWS}; maximum ${MAX_ROWS}.`,
      },
    },
  },
  deferred: ["query"],
  check: ({ query, timeout_ms, max_rows }) => {
    const problems: string[] = []
    if (typeof query !== "string" || !query.trim()) {
      problems.push("parameters.query is required")
    } else if (query.length > MAX_QUERY_LENGTH) {
      problems.push(`parameters.query must be at most ${MAX_QUERY_LENGTH} characters`)
    }
    if (typeof timeout_ms === "number" && (!Number.isInteger(timeout_ms) || timeout_ms < 1 || timeout_ms > MAX_TIMEOUT_MS)) {
      problems.push(`parameters.timeout_ms must be a whole number from 1 to ${MAX_TIMEOUT_MS}`)
    }
    if (typeof max_rows === "number" && (!Number.isInteger(max_rows) || max_rows < 1 || max_rows > MAX_ROWS)) {
      problems.push(`parameters.max_rows must be a whole number from 1 to ${MAX_ROWS}`)
    }
    return problems
  },
  execute: async ({ parameters, container }) => {
    const query = parameters.query
    if (typeof query !== "string" || !query.trim()) {
      throw new MedusaError(MedusaError.Types.INVALID_DATA, "postgres_query: query is required")
    }
    if (query.length > MAX_QUERY_LENGTH) {
      throw new MedusaError(MedusaError.Types.INVALID_DATA, `postgres_query: query exceeds ${MAX_QUERY_LENGTH} characters`)
    }

    const timeout = Math.min(Math.max(Math.trunc(Number(parameters.timeout_ms)) || DEFAULT_TIMEOUT_MS, 1), MAX_TIMEOUT_MS)
    const maxRows = Math.min(Math.max(Math.trunc(Number(parameters.max_rows)) || DEFAULT_MAX_ROWS, 1), MAX_ROWS)
    const bindings = parameters.bindings ?? []
    if (!Array.isArray(bindings)) {
      throw new MedusaError(MedusaError.Types.INVALID_DATA, "postgres_query: bindings must be an array")
    }

    const knex = container.resolve(ContainerRegistrationKeys.PG_CONNECTION)
    const result = await knex.raw(query, bindings as any).timeout(timeout, { cancel: true })
    const rows = Array.isArray(result.rows) ? result.rows : []
    const returnedRows = rows.slice(0, maxRows)
    const rowCount = typeof result.rowCount === "number" ? result.rowCount : rows.length

    return {
      output: {
        rows: returnedRows,
        row_count: rowCount,
        returned_rows: returnedRows.length,
        truncated: rows.length > returnedRows.length,
        command: result.command ?? null,
      },
      logs: [`PostgreSQL ${result.command ?? "query"}: ${returnedRows.length}${rows.length > returnedRows.length ? ` of ${rows.length} returned rows` : " rows"}`],
    }
  },
}
