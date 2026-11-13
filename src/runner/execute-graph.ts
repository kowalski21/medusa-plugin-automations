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
