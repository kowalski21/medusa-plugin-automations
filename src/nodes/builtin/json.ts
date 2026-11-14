import type { NodeDefinition } from "../registry"

type JsonParameters = {
  /** JSON source text. Expressions in string values are resolved at run time. */
  json?: string
}

function resolveExpressions(
  value: unknown,
  evaluate?: (expression: unknown) => unknown
): unknown {
  if (typeof value === "string") {
    return evaluate ? evaluate(value) : value
  }
  if (Array.isArray(value)) {
    return value.map((item) => resolveExpressions(item, evaluate))
  }
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, resolveExpressions(item, evaluate)])
    )
  }
  return value
}

export const jsonNode: NodeDefinition<JsonParameters> = {
  type: "json",
  label: "JsonNode",
  description: "Outputs any JSON value you define: an object, array, string, number, boolean, or null.",
  parameters: {
    type: "object",
    properties: {
      json: {
        type: "string",
        description: "The JSON value to output. Expressions can be used inside string values.",
      },
    },
  },
  check: ({ json }) => {
    if (json === undefined) return []
    try {
      JSON.parse(json)
      return []
    } catch (error) {
      return [`parameters.json: ${(error as Error).message}`]
    }
  },
  execute: ({ parameters, evaluate }) => {
    const value = JSON.parse(parameters.json ?? "{}") as unknown
    return { output: resolveExpressions(value, evaluate) }
  },
}
