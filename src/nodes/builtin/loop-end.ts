import type { NodeDefinition } from "../registry"

export const loopEndNode: NodeDefinition = {
  type: "loop_end",
  label: "Loop end",
  description: "Completes one durable loop iteration. Connect every body path here, using Merge when paths join. Its input becomes this item's result; the loop's done output carries the ordered results.",
  durableOnly: true,
  outputs: [],
  execute: ({ input }) => ({ output: input }),
}
