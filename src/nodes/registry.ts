import { MedusaContainer } from "@medusajs/framework/types"
import type { JsonSchema } from "../discovery/schema"
import { AutomationTrigger } from "../types"
import { workflowNodeFor } from "./builtin/workflow-node"
import type { OutputsFrom } from "./outputs"

export type NodeExecuteArgs<TParameters = Record<string, any>> = {
  /** The node's parameters with every expression already resolved. */
  parameters: TParameters
  /** Output of the node that led here (the trigger data for the first node). */
  input: unknown
  trigger: AutomationTrigger
  automation: { id: string; name: string }
  /** The id of the run this node belongs to. */
  run_id?: string
  container: MedusaContainer
  /** Set in durable mode only. `attempt` starts at 1 and grows on retries. */
  durable?: { run_id: string; node_id: string; attempt: number }
}

export type NodeResult = {
  /** Becomes `$json` for the next node. Must be JSON-serialisable. */
  output: unknown
  /** Which output to follow. Defaults to `main`. */
  branch?: string
  /** Text to show with this node in the run log. */
  logs?: string[]
  /** Durable mode: data kept for `compensate`. Must be JSON-serialisable. */
  compensation?: unknown
}

export type NodeDefinition<TParameters = Record<string, any>> = {
  type: string
  label: string
  description?: string
  /** Output names, for the editor. Defaults to `["main"]`. */
  outputs?: string[]
  /** Outputs named by the node's settings, such as one per case of a switch. */
  outputsFrom?: OutputsFrom
  /**
   * JSON Schema of the node's parameters. The editor builds its form from
   * it, and saving an automation is refused when a node's parameters do not
   * match. Any string starting with `=` is an expression and always passes.
   */
  parameters?: JsonSchema
  /**
   * Checks that a schema cannot express (one of two fields is needed, say).
   * Returns a message per problem; saving is refused while there are any.
   * Expressions (strings starting with `=`) cannot be checked before the run,
   * so they should be treated as valid.
   */
  check?(parameters: TParameters): string[]
  /** True when the node only works in durable mode (e.g. `wait`). */
  durableOnly?: boolean
  execute(
    args: NodeExecuteArgs<TParameters>
  ): Promise<NodeResult> | NodeResult
  /**
   * Makes the node a pausing node in durable mode. Instead of running
   * `execute`, the step parks until `resume_at`, then passes its input on.
   */
  suspend?(
    args: NodeExecuteArgs<TParameters>
  ): Promise<{ resume_at: Date }> | { resume_at: Date }
  /**
   * Undoes the node's effect when a later node fails for good. Called in
   * durable mode, in reverse order, for nodes that completed. `compensation`
   * is whatever `execute` returned as `compensation`.
   */
  compensate?(
    args: NodeExecuteArgs<TParameters> & { output: unknown; compensation?: unknown }
  ): Promise<void> | void
}

const registry = new Map<string, NodeDefinition<any>>()

/**
 * Registers a node type. Applications and other plugins can call this at
 * load time (for example from a loader) to add their own nodes.
 */
export function registerNode<TParameters>(
  definition: NodeDefinition<TParameters>
): void {
  registry.set(definition.type, definition)
}

export function getNode(type: string): NodeDefinition | undefined {
  // `workflow:<id>` nodes are made from the registered workflows
  return registry.get(type) ?? workflowNodeFor(type)
}

export function listNodes(): NodeDefinition[] {
  return [...registry.values()]
}
