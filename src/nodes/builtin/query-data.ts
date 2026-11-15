import { ContainerRegistrationKeys, MedusaError } from "@medusajs/framework/utils"
import { NodeDefinition } from "../registry"

type QueryParameters = {
  entity?: string
  fields?: string[]
  filters?: Record<string, unknown>
  order?: Record<string, string>
  limit?: number
  offset?: number
}

const DEFAULT_LIMIT = 50
const MAX_LIMIT = 1000

export const queryDataNode: NodeDefinition<QueryParameters> = {
  type: "query",
  label: "Query data",
  description:
    "Reads records with Medusa's Query, for example orders or customers, and outputs `{ data, count }`.",
  parameters: {
    type: "object",
    required: ["entity"],
    properties: {
      entity: {
        type: "string",
        description: "Choose a Query Graph entity loaded by this Medusa app.",
        "x-query-entity": true,
      },
      fields: {
        type: "array",
        items: { type: "string" },
        description: "Fields to return, such as id, email, items.*. Defaults to id.",
        "x-query-fields": true,
      },
      filters: { type: "object", additionalProperties: {}, description: "For example { email: \"a@b.com\" }." },
      order: { type: "object", additionalProperties: { enum: ["ASC", "DESC"] }, description: "For example { created_at: \"DESC\" }." },
      limit: { type: "number", description: `How many records at most. Defaults to ${DEFAULT_LIMIT}, up to ${MAX_LIMIT}.` },
      offset: { type: "number", description: "How many records to skip." },
    },
  },
  check: ({ limit, offset }) => {
    const problems: string[] = []
    const literal = (v: unknown) => typeof v === "number"
    if (literal(limit) && (!Number.isInteger(limit) || (limit as number) < 1 || (limit as number) > MAX_LIMIT)) {
      problems.push(`parameters.limit: must be a whole number from 1 to ${MAX_LIMIT}`)
    }
    if (literal(offset) && (!Number.isInteger(offset) || (offset as number) < 0)) {
      problems.push("parameters.offset: must be a whole number, 0 or more")
    }
    return problems
  },
  execute: async ({ parameters, container }) => {
    if (!parameters.entity || typeof parameters.entity !== "string") {
      throw new MedusaError(MedusaError.Types.INVALID_DATA, "query: entity is required")
    }
    const take = Math.min(Math.max(Math.trunc(Number(parameters.limit)) || DEFAULT_LIMIT, 1), MAX_LIMIT)
    const skip = Math.max(Math.trunc(Number(parameters.offset)) || 0, 0)

    const query = container.resolve(ContainerRegistrationKeys.QUERY)
    const { data, metadata } = await query.graph({
      entity: parameters.entity,
      fields: parameters.fields?.length ? parameters.fields : ["id"],
      filters: parameters.filters ?? {},
      pagination: { take, skip, ...(parameters.order ? { order: parameters.order } : {}) },
    } as any)

    return {
      output: { data, count: metadata?.count ?? data.length },
      logs: [`${parameters.entity}: ${data.length} of ${metadata?.count ?? data.length}`],
    }
  },
}
