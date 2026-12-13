import type { NodeDefinition } from "../registry"

export const returnDataNode: NodeDefinition = {
  type: "return_data",
  label: "Return Data",
  outputs: [],
  description:
    "Set the automation result explicitly. End one branch with this node. Leave value unset to return the incoming data.",
  parameters: {
    type: "object",
    properties: {
      value: { description: "The result received by the parent. Use an expression or a JSON value." },
    },
  },
  execute: ({ parameters, input }) => ({ output: parameters.value === undefined ? input : parameters.value }),
}
