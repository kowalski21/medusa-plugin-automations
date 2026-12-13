import { MedusaContainer } from "@medusajs/framework/types"
import type { JsonSchema } from "../discovery/schema"
import { AttachmentPort, AutomationTrigger } from "../types"
import { workflowNodeFor } from "./builtin/workflow-node"
import type { CredentialSession } from "../credentials"
import type { OutputsFrom } from "./outputs"

export type NodeExecuteArgs<TParameters = Record<string, any>> = {
  /** The node's parameters with every expression already resolved. */
  parameters: TParameters
  /** Output of the node that led here (the trigger data for the first node). */
  input: unknown
  trigger: AutomationTrigger
  automation: { id: string; name: string }
  /** The id of the run this node belongs to. */
  node_id?: string
  run_id?: string
  container: MedusaContainer
  /**
   * The credentials of this run: `get(name)` returns a stored credential's fields. Whatever it hands out
   * is taken out of the run log. Not set when a node runs outside a run.
   */
  credentials?: CredentialSession
  /**
   * Aborted when the run is canceled (simple mode). A node that waits for something
   * slow should stop waiting when it fires.
   */
  signal?: AbortSignal
  /** Set in durable mode only. `attempt` starts at 1 and grows on retries. */
  durable?: { run_id: string; node_id: string; attempt: number; approved?: boolean }
  /**
   * Evaluates an expression that was left unresolved (see `deferred`), with
   * extra variables such as `$item`. Anything that is not an expression is returned as is.
   */
  evaluate?: (expression: unknown, scope?: Record<string, unknown>) => unknown
  /**
   * Simple mode: an object that belongs to this node in this run and is kept between
   * its executions, which is how a loop remembers where it is. Empty on the first one.
   */
  state?: Record<string, unknown>
  /**
   * Nodes with `joins` only: what each node that connects to this one delivered,
   * in the order of the connections.
   */
  inputs?: { node_id: string; node_name: string; output: unknown; branch: string }[]
  /**
   * Runs the sub-nodes bound to a named port with the supplied input. `node_name` runs only that sub-node
   * (an error if none of that name is on the port), and `silent` leaves the call out of the run log, for a lookup
   * such as asking each tool what it does.
   */
  runAttachments?: (port: string, input: unknown, options?: { node_name?: string; silent?: boolean }) => Promise<{ node_name: string; output: unknown }[]>
}

/** What a parked node is waiting for besides time, shown in the run log. */
export type NodePending = {
  kind: "approval"; title: string; message?: string
  /** When the reminder is due, and when it was sent (set by the maintenance job). */
  remind_at?: string
  reminded_at?: string
  /** Who to email when the reminder is due, and with which template; the event is raised either way. */
  remind_to?: string[]
  remind_template?: string
  /** Why the email could not be sent, if it could not. */
  reminder_error?: string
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
  /** The port kind(s) this sub-node plugs into. A reusable sub-node lists several. */
  attachmentKind?: string | string[]
  attachmentPorts?: AttachmentPort[]
  usesEmbeddedAttachments?(parameters: TParameters): boolean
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
  /** True when the node only works in simple mode (it needs a cycle in the graph, or state kept between executions). */
  simpleOnly?: boolean
  /**
   * Names of top-level parameters that are not resolved before the node runs. The node
   * evaluates them itself with `evaluate`, once per item, so `$item` can be used in them.
   */
  deferred?: string[]
  /**
   * The node waits for what all the nodes that connect to it delivered and runs once with
   * `inputs`. When the rest of the run is over, one that is still missing something runs with
   * what it has, so a branch that was not taken does not hold it forever.
   */
  joins?: boolean
  /** The node keeps `state` between executions, so a failed run cannot be retried from the middle. */
  stateful?: boolean
  /**
   * Durable: what a waiting node gives when its time is up and nobody resumed it.
   * Without it the node passes its input on through `main`.
   */
  timeoutResult?(input: unknown): { output: unknown; branch: string }
  execute(
    args: NodeExecuteArgs<TParameters>
  ): Promise<NodeResult> | NodeResult
  /**
   * Makes the node a pausing node in durable mode. Instead of running
   * `execute`, the step parks until `resume_at`, then passes its input on.
   */
  suspend?(
    args: NodeExecuteArgs<TParameters>
  ): Promise<{ resume_at: Date; pending?: NodePending }> | { resume_at: Date; pending?: NodePending }
  /**
   * Durable: a short live status for a waiting node, such as "1 of 2 approved", shown under
   * the node on the canvas. `pending` is what `suspend` returned. It is read each time a
   * waiting run is shown, so keep it cheap; a thrown error just hides it.
   */
  progress?(args: {
    pending: unknown
    run_id: string
    automation_id: string
    container: MedusaContainer
  }): Promise<string[] | undefined> | string[] | undefined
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

/** The port kinds a sub-node can attach to; empty for a node that is not a sub-node. */
export const attachmentKindsOf = (definition?: { attachmentKind?: string | string[] }): string[] =>
  [definition?.attachmentKind ?? []].flat()
