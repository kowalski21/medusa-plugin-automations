import { contractProblems } from "../automation-contract"
import { workflowPreset } from "../discovery/workflow-presets"
import { validateWorkflowParameters } from "../discovery/catalog"
import { validateAgainstSchema } from "../discovery/validate-input"
import { getNode } from "../nodes"
import { workflowIdOf } from "../nodes/builtin/workflow-node"
import { validateAttachments } from "./attachments"
import { loopScopes } from "./loop-scopes"
import { outputsOf } from "../nodes/outputs"
import { AutomationExecutionMode, AutomationGraph } from "../types"

export const TRIGGER_NODE_TYPE = "trigger"

/** Node ids become part of workflow step names, so keep them plain. */
const DURABLE_NODE_ID = /^[A-Za-z0-9_-]{1,64}$/

const OPTION_LIMITS = {
  max_retries: { min: 0, max: 10 },
  retry_interval: { min: 1, max: 3600 },
  timeout_seconds: { min: 1, max: 3600 },
} as const

/** True when the connections form a cycle. */
export function hasCycle(graph: AutomationGraph): boolean {
  const incoming = new Map<string, number>()
  const outgoing = new Map<string, string[]>()

  for (const node of graph.nodes) {
    incoming.set(node.id, 0)
    outgoing.set(node.id, [])
  }
  for (const connection of graph.connections) {
    if (!incoming.has(connection.source) || !incoming.has(connection.target)) {
      continue
    }
    incoming.set(connection.target, incoming.get(connection.target)! + 1)
    outgoing.get(connection.source)!.push(connection.target)
  }

  const ready = [...incoming].filter(([, count]) => count === 0).map(([id]) => id)
  let visited = 0

  while (ready.length) {
    const id = ready.pop()!
    visited++
    for (const target of outgoing.get(id)!) {
      const remaining = incoming.get(target)! - 1
      incoming.set(target, remaining)
      if (remaining === 0) {
        ready.push(target)
      }
    }
  }

  return visited !== graph.nodes.length
}

/**
 * Returns the problems found in a graph; an empty array means it is valid.
 * Durable mode is stricter: the graph must be acyclic, because a workflow
 * cannot loop back on itself.
 */
export function validateGraph(
  graph: AutomationGraph,
  {
    mode = "simple",
    checkParameters = true,
    checkFanIn = checkParameters,
  }: { mode?: AutomationExecutionMode; checkParameters?: boolean; checkFanIn?: boolean } = {}
): string[] {
  const errors: string[] = checkParameters ? contractProblems(graph) : []
  const ids = new Set<string>()
  const names = new Set<string>()

  for (const node of graph.nodes) {
    if (ids.has(node.id)) {
      errors.push(`Duplicate node id "${node.id}"`)
    }
    if (names.has(node.name)) {
      errors.push(`Duplicate node name "${node.name}"`)
    }

    const definition = getNode(node.type)
    if (!definition) {
      errors.push(`Node "${node.name}" has unknown type "${node.type}"`)
    } else if (workflowIdOf(node.type)) {
      // Input is checked when an automation is saved. Editing a workflow's
      // schema later must not break automations that already exist.
      for (const message of checkParameters ? validateWorkflowParameters(
        workflowIdOf(node.type)!,
        node.parameters
      ) : []) {
        errors.push(`Node "${node.name}" (${node.type}): ${message}`)
      }
    } else {
      if (definition.simpleOnly && mode === "durable") {
        errors.push(
          `Node "${node.name}" (${node.type}) needs execution_mode simple; in durable mode use Run automation with "Run once for each item"`
        )
      }
      if (definition.durableOnly && mode !== "durable") {
        errors.push(
          `Node "${node.name}" (${node.type}) needs execution_mode durable`
        )
      }
      if (checkParameters && definition.parameters) {
        for (const message of validateAgainstSchema(
          node.parameters ?? {},
          definition.parameters,
          {},
          "parameters"
        )) {
          errors.push(`Node "${node.name}" (${node.type}): ${message}`)
        }
      }
      if (checkParameters && definition.check) {
        for (const message of definition.check(node.parameters ?? {})) {
          errors.push(`Node "${node.name}" (${node.type}): ${message}`)
        }
      }
    }

    const generic = node.type === "run_workflow"
    const id = generic ? node.parameters?.workflow_id : workflowIdOf(node.type)
    if (checkParameters && typeof id === "string") {
      if (generic && node.parameters?.idempotency_key !== undefined && mode !== "durable") errors.push(`Node "${node.name}" needs durable mode for a workflow key`)
      if (workflowPreset(id)?.requireApproval || (generic && node.parameters?.require_approval)) {
        const incoming = graph.connections.filter(c => c.target === node.id)
        if (mode !== "durable" || !incoming.length || incoming.some(c => c.output !== "approved" || !graph.nodes.some(n => n.id === c.source && n.type === "approval"))) {
          errors.push(`Node "${node.name}" must follow the approved output of Human approval in durable mode`)
        }
      }
    }

    if (mode === "durable" && !DURABLE_NODE_ID.test(node.id)) {
      errors.push(
        `Node id "${node.id}" must be 1-64 letters, digits, "_" or "-" in durable mode`
      )
    }

    if (node.on_error !== undefined) {
      if (!["stop", "continue", "branch"].includes(node.on_error)) {
        errors.push(`Node "${node.name}": on_error must be stop, continue or branch`)
      } else if (node.on_error !== "stop" && ["trigger", "loop", "loop_end"].includes(node.type)) {
        errors.push(`Node "${node.name}" (${node.type}) cannot carry on after an error; use stop`)
      }
    }

    if (node.type === "loop" && mode === "durable" && node.options && Object.keys(node.options).length) {
      errors.push(`Loop "${node.name}": configure retries and timeouts on its body nodes instead`)
    }

    if (node.options) {
      if (node.options.retry_backoff && !["fixed","exponential"].includes(node.options.retry_backoff)) errors.push(`Node "${node.name}" needs a fixed or exponential retry delay`)
      if (mode !== "durable") {
        errors.push(`Node "${node.name}" has options, which need execution_mode durable`)
      }
      for (const [key, limit] of Object.entries(OPTION_LIMITS)) {
        const value = (node.options as Record<string, unknown>)[key]
        if (
          value !== undefined &&
          (!Number.isInteger(value) ||
            (value as number) < limit.min ||
            (value as number) > limit.max)
        ) {
          errors.push(
            `Node "${node.name}" option ${key} must be an integer from ${limit.min} to ${limit.max}`
          )
        }
      }
    }

    ids.add(node.id)
    names.add(node.name)
  }

  const triggers = graph.nodes.filter((node) => node.type === TRIGGER_NODE_TYPE)
  if (triggers.length !== 1) {
    errors.push(
      `An automation needs exactly one trigger node, found ${triggers.length}`
    )
  }

  for (const connection of graph.connections) {
    if (!ids.has(connection.source)) {
      errors.push(`Connection from unknown node "${connection.source}"`)
    }
    if (!ids.has(connection.target)) {
      errors.push(`Connection to unknown node "${connection.target}"`)
    }
    if (triggers.some((trigger) => trigger.id === connection.target)) {
      errors.push("The trigger node cannot have incoming connections")
    }
  }

  // An ordinary node must have one source in either execution mode. Explicit joins
  // make fan-in independent of the executor's delivery semantics.
  if (checkFanIn) {
    const wires = new Set<string>()
    for (const connection of graph.connections) {
      const key = JSON.stringify([connection.source, connection.target, connection.output ?? "main"])
      if (wires.has(key)) errors.push(`Duplicate connection from "${connection.source}" to "${connection.target}"`)
      wires.add(key)
    }
    for (const node of graph.nodes) {
      const sources = new Set(graph.connections.filter((c) => c.target === node.id).map((c) => c.source))
      if (sources.size > 1 && !getNode(node.type)?.joins && !(mode === "simple" && (getNode(node.type)?.simpleOnly || node.type === "loop"))) {
        errors.push(`Node "${node.name}" has multiple incoming sources; connect them through a Merge node first`)
      }
    }
  }

  // A wire must leave by an output the node has. Not checked while running: a
  // wire left over from an edit is then just never followed.
  if (checkParameters) {
    const byId = new Map(graph.nodes.map((node) => [node.id, node]))
    for (const connection of graph.connections) {
      const source = byId.get(connection.source)
      const definition = source && getNode(source.type)
      if (!source || !definition || workflowIdOf(source.type)) continue
      const available = outputsOf(definition, source.parameters, source.on_error)
      const used = connection.output ?? "main"
      if (definition.outputs !== undefined && !available.includes(used)) {
        errors.push(
          available.length
            ? `Node "${source.name}" has no output "${used}"; it has ${available.map((o) => `"${o}"`).join(", ")}`
            : `Node "${source.name}" has no outputs, so nothing can follow it`
        )
      }
    }
  }

  errors.push(...validateAttachments(graph))
  if (mode === "durable") errors.push(...loopScopes(graph).errors)
  if (mode === "simple") errors.push(...simpleLoopProblems(graph))

  if (mode === "durable" && hasCycle(graph)) {
    errors.push("A durable automation cannot contain a cycle")
  }

  return errors
}

/**
 * A simple loop body returns to the loop by a wire. Every node of the body must be able to get back,
 * and only one node may return: two returns would count one pass twice and skip items.
 */
function simpleLoopProblems(graph: AutomationGraph): string[] {
  const errors: string[] = []
  for (const loop of graph.nodes.filter((node) => node.type === "loop")) {
    const body = new Set<string>()
    const queue = graph.connections.filter((c) => c.source === loop.id && c.output === "loop").map((c) => c.target)
    while (queue.length) {
      const id = queue.pop()!
      if (id === loop.id || body.has(id)) continue
      body.add(id)
      queue.push(...graph.connections.filter((c) => c.source === id).map((c) => c.target))
    }
    if (!body.size) continue
    const returning = new Set(graph.connections.filter((c) => c.target === loop.id && body.has(c.source)).map((c) => c.source))
    if (returning.size > 1) {
      errors.push(`Loop "${loop.name}": only one node can connect back to it; join the body paths with Merge first`)
    }
    const back = new Set(returning)
    for (let changed = true; changed; ) {
      changed = false
      for (const c of graph.connections) {
        if (body.has(c.source) && back.has(c.target) && !back.has(c.source)) {
          back.add(c.source)
          changed = true
        }
      }
    }
    const lost = graph.nodes.filter((node) => body.has(node.id) && !back.has(node.id))
    if (lost.length) {
      errors.push(`Loop "${loop.name}": ${lost.map((n) => `"${n.name}"`).join(", ")} cannot lead back to the loop, so the run would stop there without reaching done`)
    }
  }
  return errors
}
