import { MedusaContainer } from "@medusajs/framework/types"
import {
  EvaluationLimits,
  resolveParameters,
} from "../expression"
import { getNode } from "../nodes"
import {
  AutomationGraph,
  AutomationNode,
  AutomationTrigger,
  NodeRun,
} from "../types"
import { buildExpressionContext, forLog } from "./run-node"
import { TRIGGER_NODE_TYPE, validateGraph } from "./validate-graph"

export type ExecuteGraphInput = {
  graph: AutomationGraph
  trigger: AutomationTrigger
  automation: { id: string; name: string; variables?: Record<string, unknown> | null }
  runId: string
  container: MedusaContainer
  /** Upper bound on node executions in one run. Stops cyclic graphs. */
  maxNodeExecutions?: number
  expressionLimits?: Partial<EvaluationLimits>
  /**
   * The node log of a failed run of this same graph. Its successful nodes are
   * not run again: their recorded results are replayed, and execution carries
   * on from the node that failed.
   */
  resume?: NodeRun[]
}

export type ExecuteGraphResult = {
  status: "success" | "failed"
  node_runs: NodeRun[]
  error?: string
}

const DEFAULT_MAX_NODE_EXECUTIONS = 200
/**
 * Runs an automation graph from its trigger node.
 *
 * Nodes run one at a time, breadth first. Each connection delivers the
 * source node's output to its target, so a node with two incoming
 * connections runs once per delivery. The first failing node fails the run.
 */
export async function executeGraph({
  graph,
  trigger,
  automation,
  runId,
  container,
  maxNodeExecutions = DEFAULT_MAX_NODE_EXECUTIONS,
  expressionLimits,
  resume,
}: ExecuteGraphInput): Promise<ExecuteGraphResult> {
  const nodeRuns: NodeRun[] = []

  const problems = validateGraph(graph, { mode: "simple", checkParameters: false })
  if (problems.length) {
    return { status: "failed", node_runs: nodeRuns, error: problems.join("; ") }
  }

  const start = graph.nodes.find((node) => node.type === TRIGGER_NODE_TYPE)!
  const nodesById = new Map(graph.nodes.map((node) => [node.id, node]))
  const outputsByName: Record<string, unknown> = Object.create(null)
  const now = new Date()

  const queue: { node: AutomationNode; input: unknown }[] = [
    { node: start, input: trigger.data },
  ]

  if (resume) {
    const replayed = replayRun(resume, queue, nodesById, graph, outputsByName)
    if (typeof replayed === "string") {
      return { status: "failed", node_runs: nodeRuns, error: replayed }
    }
    nodeRuns.push(...replayed)
  }

  while (queue.length) {
    if (nodeRuns.length >= maxNodeExecutions) {
      return {
        status: "failed",
        node_runs: nodeRuns,
        error: `Stopped after ${maxNodeExecutions} node executions; the graph probably loops`,
      }
    }

    const { node, input } = queue.shift()!
    const startedAt = new Date().toISOString()

    const context = buildExpressionContext({
      trigger,
      automation,
      runId,
      now,
      input,
      outputsByName,
    })

    try {
      if (node.pinned && trigger.type === "manual" && node.type !== TRIGGER_NODE_TYPE) {
        // a pinned node is not run: its sample stands in for the result
        outputsByName[node.name] = node.pinned.output
        nodeRuns.push({
          node_id: node.id,
          node_name: node.name,
          node_type: node.type,
          status: "success",
          input: forLog(input),
          output: forLog(node.pinned.output),
          branch: "main",
          pinned: true,
          started_at: startedAt,
          finished_at: startedAt,
        })
        for (const connection of graph.connections) {
          if (connection.source === node.id && (connection.output ?? "main") === "main") {
            queue.push({ node: nodesById.get(connection.target)!, input: node.pinned.output })
          }
        }
        continue
      }

      const definition = getNode(node.type)!
      const parameters = resolveParameters(
        node.parameters ?? {},
        context,
        expressionLimits
      )

      const result = await definition.execute({
        parameters,
        input,
        trigger,
        automation: { id: automation.id, name: automation.name },
        run_id: runId,
        container,
      })

      const branch = result.branch ?? "main"
      outputsByName[node.name] = result.output

      nodeRuns.push({
        node_id: node.id,
        node_name: node.name,
        node_type: node.type,
        status: "success",
        input: forLog(input),
        output: forLog(result.output),
        branch,
        ...(result.logs?.length ? { logs: result.logs } : {}),
        started_at: startedAt,
        finished_at: new Date().toISOString(),
      })

      for (const connection of graph.connections) {
        if (
          connection.source === node.id &&
          (connection.output ?? "main") === branch
        ) {
          queue.push({
            node: nodesById.get(connection.target)!,
            input: result.output,
          })
        }
      }
    } catch (error) {
      const message = (error as Error)?.message ?? String(error)

      nodeRuns.push({
        node_id: node.id,
        node_name: node.name,
        node_type: node.type,
        status: "failed",
        input: forLog(input),
        error: message,
        started_at: startedAt,
        finished_at: new Date().toISOString(),
      })

      return {
        status: "failed",
        node_runs: nodeRuns,
        error: `Node "${node.name}" failed: ${message}`,
      }
    }
  }

  return { status: "success", node_runs: nodeRuns }
}

/** A recorded value that was cut short or could not be stored cannot stand in for the real one. */
const isPlaceholder = (value: unknown) =>
  typeof value === "string" && (value.startsWith("[truncated:") || value === "[not serialisable]")

/**
 * Plays a failed run's successful nodes back into the queue, without running
 * them, until the queue stands at the node that failed. Returns the replayed
 * entries for the new run's log, or a message when the run cannot be resumed.
 */
function replayRun(
  recorded: NodeRun[],
  queue: { node: AutomationNode; input: unknown }[],
  nodesById: Map<string, AutomationNode>,
  graph: AutomationGraph,
  outputsByName: Record<string, unknown>
): NodeRun[] | string {
  const last = recorded[recorded.length - 1]
  if (!last || last.status !== "failed") {
    return "Only a run that stopped at a failed node can be retried from it"
  }

  const replayed: NodeRun[] = []
  for (const item of recorded.slice(0, -1)) {
    const entry = queue.shift()
    if (item.status !== "success" || !entry || entry.node.id !== item.node_id) {
      return "The recorded run does not match its graph, so it cannot be resumed. Run it again from the start"
    }
    if (isPlaceholder(item.output)) {
      return `The saved result of "${item.node_name}" was too large to keep, so the run cannot be resumed. Run it again from the start`
    }

    outputsByName[entry.node.name] = item.output
    replayed.push({ ...item, reused: true })

    const branch = item.branch ?? "main"
    for (const connection of graph.connections) {
      if (connection.source === item.node_id && (connection.output ?? "main") === branch) {
        queue.push({ node: nodesById.get(connection.target)!, input: item.output })
      }
    }
  }

  if (queue[0]?.node.id !== last.node_id) {
    return "The recorded run does not match its graph, so it cannot be resumed. Run it again from the start"
  }
  return replayed
}
