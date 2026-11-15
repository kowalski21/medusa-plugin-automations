import type { NodeDefinition } from "../registry"

/** Passes its input on unchanged. Useful to tidy a graph or to hold a place. */
export const noOpNode: NodeDefinition = {
  type: "no_op",
  label: "No operation",
  description: "Passes its input on unchanged. Use it to tidy the graph or to join paths visually.",
  parameters: { type: "object", properties: {} },
  execute: ({ input }) => ({ output: input }),
}
