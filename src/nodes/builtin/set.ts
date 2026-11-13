import { NodeDefinition } from "../registry"

type SetParameters = {
  /** The object to output. Usually built from expressions. */
  values?: Record<string, unknown>
  /** Merge `values` over the incoming data instead of replacing it. */
  keep_input?: boolean
}

export const setNode: NodeDefinition<SetParameters> = {
  type: "set",
  label: "Set fields",
  description: "Builds the data passed to the next node.",
  parameters: {
    type: "object",
    properties: {
      values: {
        type: "object",
        additionalProperties: {},
        description: "The fields to output. Each value can be an expression.",
      },
      keep_input: {
        type: "boolean",
        description: "Merge the fields over the incoming data instead of replacing it.",
      },
    },
  },
  execute: ({ parameters, input }) => {
    const values = parameters.values ?? {}
    const isObject =
      typeof input === "object" && input !== null && !Array.isArray(input)

    return {
      output: parameters.keep_input && isObject ? { ...input, ...values } : values,
    }
  },
}
