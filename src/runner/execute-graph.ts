import { checkValue } from "../automation-contract"
import { MedusaContainer } from "@medusajs/framework/types"
import { CredentialSession } from "../credentials"
import { EvaluationLimits } from "../expression"
import { getNode } from "../nodes"
import type { NodeExecuteArgs } from "../nodes/registry"
import {
  AutomationGraph,
  AutomationNode,
  AutomationTrigger,
  NodeRun,
} from "../types"
import { buildExpressionContext, continuesOnError, errorContinuation, forLog, makeEvaluate, resolveNodeParameters } from "./run-node"
import { attachmentRunner } from "./attachments"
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
  /**
   * Asked about once a second while the run goes on. When it answers true the run stops:
   * the node that is running is told through `signal`, and no further node starts.
   */
  isCanceled?: () => Promise<boolean>
}

export type ExecuteGraphResult = {
  status: "success" | "failed" | "canceled"
  node_runs: NodeRun[]
  output?: unknown
  error?: string
}

/** Loops count: every pass through the body adds its nodes. Raise it for long lists with `AUTOMATIONS_MAX_NODE_EXECUTIONS`. */
const DEFAULT_MAX_NODE_EXECUTIONS = Number(process.env.AUTOMATIONS_MAX_NODE_EXECUTIONS) || 1000
const MAX_LOOP_BUDGET = 100_000

type Queued = {
  node: AutomationNode
  input: unknown
  /** The node that delivered it, which a joining node needs to tell its inputs apart. */
  from?: string
}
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
  maxNodeExecutions: explicitMax,
  expressionLimits,
  resume,
  isCanceled,
}: ExecuteGraphInput): Promise<ExecuteGraphResult> {
  const nodeRuns: NodeRun[] = []
  // A caller that sets no limit gets the default, raised by what each loop is about to repeat (up to a ceiling).
  let maxNodeExecutions = explicitMax ?? DEFAULT_MAX_NODE_EXECUTIONS
  const loopCeiling = Math.max(maxNodeExecutions, MAX_LOOP_BUDGET)
  // the credentials this run uses; what they hold is kept out of the log
  const session = new CredentialSession(container)
  const redact = session.redact

  const controller = new AbortController()
  const canceledResult = (): ExecuteGraphResult => ({ status: "canceled", node_runs: nodeRuns, error: "Canceled" })
  let watching = false
  const watcher = isCanceled
    ? setInterval(async () => {
        if (watching || controller.signal.aborted) return
        watching = true
        try {
          if (await isCanceled()) controller.abort()
        } catch {
          // the next tick asks again
        } finally {
          watching = false
        }
      }, 1000)
    : undefined
  watcher?.unref?.()
  try {
    return await runGraph()
  } finally {
    if (watcher) clearInterval(watcher)
  }

  async function runGraph(): Promise<ExecuteGraphResult> {

  const problems = validateGraph(graph, { mode: "simple", checkParameters: false })
  if (problems.length) {
    return { status: "failed", node_runs: nodeRuns, error: problems.join("; ") }
  }

  const start = graph.nodes.find((node) => node.type === TRIGGER_NODE_TYPE)!
  const nodesById = new Map(graph.nodes.map((node) => [node.id, node]))
  let returned: {value: unknown} | undefined
  let finalOutput: unknown
  const outputsByName: Record<string, unknown> = Object.create(null)
  const now = new Date()

  const queue: Queued[] = [{ node: start, input: trigger.data }]

  if (resume) {
    const stateful = graph.nodes.find((n) => getNode(n.type)?.stateful || getNode(n.type)?.joins)
    if (stateful) {
      return {
        status: "failed",
        node_runs: nodeRuns,
        error: `"${stateful.name}" keeps track of the run as it goes, so a run that uses it cannot be retried from the failed node. Run it again from the start`,
      }
    }
    const replayed = replayRun(resume, queue, nodesById, graph, outputsByName)
    if (typeof replayed === "string") {
      return { status: "failed", node_runs: nodeRuns, error: replayed }
    }
    nodeRuns.push(...replayed)
    const prior = replayed.find(item=>item.node_type==="return_data" && item.status==="success")
    if(prior) returned={value:prior.output}
  }

  // what each node remembers between its executions (a loop), and what joining nodes have been given so far
  const states = new Map<string, Record<string, unknown>>()
  const held = new Map<string, Map<string, { output: unknown; branch: string }>>()
  const sourcesOf = (id: string) => new Set(graph.connections.filter((c) => c.target === id).map((c) => c.source))
  const takeInputs = (id: string): NonNullable<NodeExecuteArgs["inputs"]> => {
    const got = held.get(id)!
    held.delete(id)
    const ordered: NonNullable<NodeExecuteArgs["inputs"]> = []
    for (const connection of graph.connections) {
      const delivery = connection.target === id ? got.get(connection.source) : undefined
      if (delivery && !ordered.some((o) => o.node_id === connection.source)) {
        ordered.push({ node_id: connection.source, node_name: nodesById.get(connection.source)?.name ?? connection.source, ...delivery })
      }
    }
    return ordered
  }

  for (;;) {
    if (controller.signal.aborted) return canceledResult()
    let next = queue.shift()
    let inputs: NodeExecuteArgs["inputs"]

    if (!next) {
      // the rest of the run is over: a join that is still missing something goes with what it has
      const waiting = held.keys().next()
      if (waiting.done) break
      inputs = takeInputs(waiting.value)
      next = { node: nodesById.get(waiting.value)!, input: inputs[0]?.output ?? null }
    } else if (getNode(next.node.type)?.joins) {
      const got = held.get(next.node.id) ?? new Map()
      got.set(next.from ?? "", { output: next.input, branch: "main" })
      held.set(next.node.id, got)
      if (got.size < sourcesOf(next.node.id).size) continue
      inputs = takeInputs(next.node.id)
      next = { node: next.node, input: inputs[0]?.output ?? next.input }
    }

    if (nodeRuns.length >= maxNodeExecutions) {
      return {
        status: "failed",
        node_runs: nodeRuns,
        error: `Stopped after ${maxNodeExecutions} node executions; the graph probably loops. A long loop can raise the limit with AUTOMATIONS_MAX_NODE_EXECUTIONS`,
      }
    }

    const { node, input } = next
    const startedAt = new Date().toISOString()

    try {
      if (node.pinned && trigger.type === "manual" && node.type !== TRIGGER_NODE_TYPE && node.type !== "return_data") {
        // a pinned node is not run: its sample stands in for the result
        finalOutput = node.pinned.output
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
            queue.push({ node: nodesById.get(connection.target)!, input: node.pinned.output, from: node.id })
          }
        }
        continue
      }

      const context = buildExpressionContext({
        trigger,
        automation,
        runId,
        now,
        input,
        outputsByName,
        credentials: await session.forSettings(node.parameters),
      })
      const definition = getNode(node.type)!
      const parameters = resolveNodeParameters(
        definition,
        node.parameters ?? {},
        context,
        expressionLimits
      )
      if (!states.has(node.id)) states.set(node.id, {})
      const startsLoop = node.type === "loop" && !states.get(node.id)!.active

      const result = await definition.execute({
        parameters,
        input,
        trigger,
        automation: { id: automation.id, name: automation.name },
        run_id: runId,
        node_id: node.id,
        container,
        evaluate: makeEvaluate(context, expressionLimits),
        state: states.get(node.id),
        signal: controller.signal,
        credentials: session,
        runAttachments: attachmentRunner({
          graph, parentId: node.id, automation, trigger, runId, now, outputsByName, session,
          container, limits: expressionLimits, signal: controller.signal,
          log: (entry) => { nodeRuns.push(entry) },
        }),
        ...(inputs ? { inputs } : {}),
      })

      if (startsLoop && explicitMax === undefined) {
        const count = (states.get(node.id)!.items as unknown[] | undefined)?.length ?? 0
        maxNodeExecutions = Math.min(loopCeiling, maxNodeExecutions + count * (loopBodySize(graph, node.id) + 1))
      }

      const branch = result.branch ?? "main"
      if(node.type==="return_data"){
        if(returned)throw new Error("Multiple Return Data nodes ran. Use mutually exclusive branches.")
        checkValue(graph,"output",result.output)
        returned={value:result.output}
      }
      finalOutput = result.output
      outputsByName[node.name] = result.output

      nodeRuns.push({
        node_id: node.id,
        node_name: node.name,
        node_type: node.type,
        status: "success",
        input: redact(forLog(input)),
        output: redact(forLog(result.output)),
        branch,
        ...(result.logs?.length ? { logs: redact(result.logs) } : {}),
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
            from: node.id,
          })
        }
      }
    } catch (error) {
      const message = (error as Error)?.message ?? String(error)
      const stopped = controller.signal.aborted

      nodeRuns.push({
        node_id: node.id,
        node_name: node.name,
        node_type: node.type,
        status: stopped ? "canceled" : "failed",
        input: redact(forLog(input)),
        error: stopped ? "Canceled while it was running" : redact(message),
        started_at: startedAt,
        finished_at: new Date().toISOString(),
      })

      if (stopped) return canceledResult()

      if (continuesOnError(node)) {
        // the run goes on with the error as this node's output
        const { output, branch } = errorContinuation(node, redact(message))
        nodeRuns[nodeRuns.length - 1].output = redact(forLog(output))
        nodeRuns[nodeRuns.length - 1].branch = branch
        finalOutput = output
        outputsByName[node.name] = output
        for (const connection of graph.connections) {
          if (connection.source === node.id && (connection.output ?? "main") === branch) {
            queue.push({ node: nodesById.get(connection.target)!, input: output, from: node.id })
          }
        }
        continue
      }
      return {
        status: "failed",
        node_runs: nodeRuns,
        error: redact(`Node "${node.name}" failed: ${message}`),
      }
    }
  }

  if (!returned && graph.nodes.some(n=>n.type==="return_data")) return { status:"failed", node_runs:nodeRuns,error:"No Return Data branch was reached" }
  return { status: "success", node_runs: nodeRuns, output: returned ? returned.value : finalOutput }
  }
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
  queue: Queued[],
  nodesById: Map<string, AutomationNode>,
  graph: AutomationGraph,
  outputsByName: Record<string, unknown>
): NodeRun[] | string {
  const last = recorded[recorded.length - 1]
  if (!last || last.status !== "failed") {
    return "Only a run that stopped at a failed node can be retried from it"
  }

  const replayed: NodeRun[] = []
  let attachments: NodeRun[] = []
  for (const item of recorded.slice(0, -1)) {
    if (item.parent_node_id) {
      attachments.push(item)
      continue
    }
    const entry = queue.shift()
    if (item.status !== "success" || !entry || entry.node.id !== item.node_id) {
      return "The recorded run does not match its graph, so it cannot be resumed. Run it again from the start"
    }
    if (isPlaceholder(item.output)) {
      return `The saved result of "${item.node_name}" was too large to keep, so the run cannot be resumed. Run it again from the start`
    }

    outputsByName[entry.node.name] = item.output
    replayed.push(...attachments.map((entry) => ({ ...entry, reused: true })), { ...item, reused: true })
    attachments = []

    const branch = item.branch ?? "main"
    for (const connection of graph.connections) {
      if (connection.source === item.node_id && (connection.output ?? "main") === branch) {
        queue.push({ node: nodesById.get(connection.target)!, input: item.output, from: item.node_id })
      }
    }
  }

  if (queue[0]?.node.id !== last.node_id) {
    return "The recorded run does not match its graph, so it cannot be resumed. Run it again from the start"
  }
  return replayed
}

/** How many nodes one pass of a simple loop can run: everything reachable from its loop output before it returns. */
function loopBodySize(graph: AutomationGraph, loopId: string): number {
  const seen = new Set<string>()
  const queue = graph.connections.filter((c) => c.source === loopId && c.output === "loop").map((c) => c.target)
  while (queue.length) {
    const id = queue.pop()!
    if (id === loopId || seen.has(id)) continue
    seen.add(id)
    queue.push(...graph.connections.filter((c) => c.source === id).map((c) => c.target))
    queue.push(...(graph.attachments ?? []).filter(({ target }) => target === id).map(({ source }) => source))
  }
  return seen.size
}
