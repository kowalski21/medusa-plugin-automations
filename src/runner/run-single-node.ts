import { checkValue, contractOf } from "../automation-contract"
import { resolvedCallProblems } from "../nodes/builtin/run-automation"
import { childGraph } from "./child-automation"
import { listFrom } from "../nodes/builtin/list-helpers"
import { inspectWorkflow } from "../nodes/builtin/run-workflow"
import { workflowIdOf } from "../nodes/builtin/workflow-node"
import { authorizeWorkflow, workflowPreset } from "../discovery/workflow-presets"
import { attachmentRunner } from "./attachments"
import { MedusaContainer } from "@medusajs/framework/types"
import { CredentialSession } from "../credentials"
import { getNode } from "../nodes"
import { AutomationGraph, AutomationNode, AutomationTrigger, NodeRun } from "../types"
import { buildExpressionContext, forLog, makeEvaluate, resolveNodeParameters } from "./run-node"

const isPlaceholder = (value: unknown) =>
  typeof value === "string" && (value.startsWith("[truncated:") || value === "[not serialisable]")

export type RunSingleNodeInput = {
  actorId?: string
  validateOnly?: boolean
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
  actorId,
  validateOnly,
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
    if (validateOnly) {
      if(node.type==="run_automation"){
        const id=parameters.automation_id
        if(typeof id!=="string" || !id || id===automation.id)throw new Error("Select a different automation")
        const errors=resolvedCallProblems(parameters)
        if(errors.length)throw new Error(errors.join(", "))
        const {child,graph:target}=await childGraph(container.resolve("automation"),id,parameters.version as number|undefined,automation.id)
        const values=parameters.for_each?listFrom("run_automation",parameters.items,value):[parameters.input===undefined?value:parameters.input]
        if(values.length>1000)throw new Error("Maximum 1,000 child inputs")
        for(const item of values)checkValue(target,"input",item)
        const output={automation:child.name,version:parameters.version??child.version,schema:contractOf(target).input?"validated":"undeclared",input:parameters.for_each?values:values[0]}
        return {node_run:session.redact({...base,status:"success" as const,output:forLog(output),finished_at:new Date().toISOString()}),input_source:source}
      }
      const id = workflowIdOf(node.type)
      if (!id && node.type !== "run_workflow") throw new Error("Validation only is available for workflow and automation calls")
      const p = id ? { workflow_id: id, input: parameters } : parameters
      const { detail } = inspectWorkflow(p, true)
      authorizeWorkflow(detail.id, automation.id, false, true)
      const output = { workflow_id: detail.id, input: p.input, schema: detail.input ? "validated" : "unavailable", approval_required: !!(p.require_approval || detail.require_approval) }
      return { node_run: session.redact({ ...base, status: "success" as const, output: forLog(output), finished_at: new Date().toISOString() }), input_source: source }
    }
    const workflowId = workflowIdOf(node.type) ?? (node.type === "run_workflow" ? parameters.workflow_id : undefined)
    if (typeof workflowId === "string") {
      const allowed = workflowPreset(workflowId)?.allowedTrialActors
      if (allowed && (!actorId || !allowed.includes(actorId))) throw new Error("You cannot execute live trials of this workflow")
    }
    const result = await definition.execute({
      evaluate: makeEvaluate(context),
      state: {},
      ...(definition.joins ? { inputs: [{ node_id: "input", node_name: "Input", output: value, branch: "main" }] } : {}),
      parameters,
      input: value,
      trigger,
      automation: { id: automation.id, name: automation.name },
      run_id: runId,
      node_id: node.id,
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
