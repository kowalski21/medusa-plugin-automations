import { attachmentRunner } from "./attachments"
import { MedusaContainer } from "@medusajs/framework/types"
import { CredentialSession } from "../credentials"
import { getNode } from "../nodes"
import { AutomationGraph, AutomationNode, AutomationTrigger, NodeRun } from "../types"
import { buildExpressionContext, forLog, makeEvaluate, resolveNodeParameters } from "./run-node"

const isPlaceholder = (value: unknown) =>
  typeof value === "string" && (value.startsWith("[truncated:") || value === "[not serialisable]")

export type RunSingleNodeInput = {
  graph: AutomationGraph
  node: AutomationNode
  automation: { id: string; name: string; variables?: Record<string, unknown> | null }
  container: MedusaContainer
  /** The newest run that has data to take from, if any. */
  lastRun?: { id: string; trigger: AutomationTrigger; node_runs?: NodeRun[] } | null
  /** Used as is when given. */
  input?: unknown
  /** The trigger the node sees instead of the last run's, such as one that carries the files chosen for a trial. */
  trigger?: AutomationTrigger
}

export type RunSingleNodeResult = {
  node_run: NodeRun
  /** Where the input came from. */
  input_source: "given" | "pinned" | "last_run" | "none"
  /** The run whose data was used, when `input_source` is `last_run`. */
  from_run_id?: string
}

/**
 * Runs one node on its own, for real, with no run record. Its input is the
 * pinned sample of the node before it, else what the node received in the
 * last run, else empty. `$('Name')` reads come from pinned samples first, then
 * from the last run.
 */
export async function runSingleNode({
  graph,
  node,
  automation,
  container,
  lastRun,
  input,
  trigger: givenTrigger,
}: RunSingleNodeInput): Promise<RunSingleNodeResult> {
  const definition = getNode(node.type)
  if (!definition) throw new Error(`Unknown node type "${node.type}"`)
  if (definition.durableOnly || definition.suspend) {
    throw new Error("This node pauses a run, so it can only be tried in a durable run")
  }

  const outputsByName: Record<string, unknown> = Object.create(null)
  const recorded = new Map<string, NodeRun>()
  for (const item of lastRun?.node_runs ?? []) {
    recorded.set(item.node_id, item)
    if (item.status === "success") {
      if (!isPlaceholder(item.output)) outputsByName[item.node_name] = item.output
    }
  }
  for (const other of graph.nodes) {
    if (other.pinned) outputsByName[other.name] = other.pinned.output
  }

  let source: RunSingleNodeResult["input_source"] = "none"
  let value: unknown = {}
  if (input !== undefined) {
    value = input
    source = "given"
  } else {
    const upstream = graph.connections
      .filter((c) => c.target === node.id)
      .map((c) => graph.nodes.find((n) => n.id === c.source))
      .find((n) => n?.pinned)
    const own = recorded.get(node.id)
    if (upstream?.pinned) {
      value = upstream.pinned.output
      source = "pinned"
    } else if (own && !isPlaceholder(own.input)) {
      value = own.input
      source = "last_run"
    }
  }

  const trigger: AutomationTrigger = givenTrigger ?? lastRun?.trigger ?? { type: "manual", data: {} }
  const runId = `single_${Date.now()}`
  const startedAt = new Date().toISOString()
  const base = { node_id: node.id, node_name: node.name, node_type: node.type, input: forLog(value), started_at: startedAt }

  const session = new CredentialSession(container)
  try {
    const context = buildExpressionContext({ trigger, automation, runId, now: new Date(), input: value, outputsByName, credentials: await session.forSettings(node.parameters) })
    const parameters = resolveNodeParameters(definition, node.parameters ?? {}, context)
    const result = await definition.execute({
      evaluate: makeEvaluate(context),
      state: {},
      ...(definition.joins ? { inputs: [{ node_id: "input", node_name: "Input", output: value, branch: "main" }] } : {}),
      parameters,
      input: value,
      trigger,
      automation: { id: automation.id, name: automation.name },
      run_id: runId,
      container,
      credentials: session,
      runAttachments: attachmentRunner({
        graph, parentId: node.id, automation, trigger, runId, now: new Date(), outputsByName, session,
        container, log: () => {},
      }),
    })
    return {
      node_run: session.redact({
        ...base,
        status: "success" as const,
        output: forLog(result.output),
        branch: result.branch ?? "main",
        ...(result.logs?.length ? { logs: result.logs } : {}),
        finished_at: new Date().toISOString(),
      }),
      input_source: source,
      ...(source === "last_run" && lastRun ? { from_run_id: lastRun.id } : {}),
    }
  } catch (error) {
    return {
      node_run: session.redact({ ...base, status: "failed" as const, error: (error as Error)?.message ?? String(error), finished_at: new Date().toISOString() }),
      input_source: source,
      ...(source === "last_run" && lastRun ? { from_run_id: lastRun.id } : {}),
    }
  }
}
