import { NodeDefinition } from "../registry"

type IfParameters = {
  /** Usually an expression, e.g. `={{ $json.total > 10000 }}`. */
  condition?: unknown
}

export const ifNode: NodeDefinition<IfParameters> = {
  type: "if",
  label: "If",
  description: "Follows the `true` or `false` output depending on a condition.",
  outputs: ["true", "false"],
  parameters: {
    type: "object",
    required: ["condition"],
    properties: {
      condition: {
        anyOf: [{ type: "string" }, { type: "boolean" }],
        description: "True or false, usually an expression such as ={{ $json.total > 10000 }}",
      },
    },
  },
  execute: ({ parameters, input }) => ({
    output: input,
    branch: parameters.condition ? "true" : "false",
  }),
}
