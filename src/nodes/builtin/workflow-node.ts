import { listRuntimeWorkflows } from "../../discovery/runtime"
import type { NodeDefinition } from "../registry"
import { executeSelectedWorkflow, undoWorkflow } from "./run-workflow"

/** A node type of the form `workflow:<workflow id>` runs that workflow. */
export const WORKFLOW_NODE_PREFIX = "workflow:"

export const workflowIdOf = (type: string): string | undefined =>
  type.startsWith(WORKFLOW_NODE_PREFIX) ? type.slice(WORKFLOW_NODE_PREFIX.length) : undefined

const labelOf = (id: string) =>
  id.replace(/[-_]+/g, " ").replace(/^\w/, (c) => c.toUpperCase())

const cache = new Map<string, NodeDefinition>()

/**
 * The node type for one registered workflow. The node's parameters are the
 * workflow's input, so `{ "customersData": [...] }` for `create-customers`,
 * and the output is the workflow's result. Returns undefined when no such
 * workflow is registered.
 */
export function workflowNodeFor(type: string): NodeDefinition | undefined {
  const workflowId = workflowIdOf(type)
  if (!workflowId) {
    return undefined
  }
  if (!listRuntimeWorkflows().some((workflow) => workflow.id === workflowId)) {
    return undefined
  }

  let definition = cache.get(type)
  if (!definition) {
    definition = {
      type,
      label: labelOf(workflowId),
      description: `Runs the "${workflowId}" workflow. Rollback depends on workflow step handlers.`,
      execute: args => executeSelectedWorkflow({ ...args, parameters: { workflow_id: workflowId, input: args.parameters } }),
      compensate: ({ container, compensation }) =>
        undoWorkflow(workflowId, compensation, container),
    }
    cache.set(type, definition)
  }
  return definition
}
