import { NodeDefinition } from "../registry"

/** Entry point of every automation. Passes the trigger data through. */
export const triggerNode: NodeDefinition = {
  type: "trigger",
  deferred: ["contract"],
  label: "Trigger",
  description: "Starts the automation and outputs the trigger data.",
  execute: ({ input }) => ({ output: input }),
}
