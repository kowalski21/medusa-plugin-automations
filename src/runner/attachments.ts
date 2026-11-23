import type { CredentialSession } from "../credentials"
import type { EvaluationLimits } from "../expression"
import { attachmentKindsOf, getNode } from "../nodes/registry"
import type { NodeExecuteArgs } from "../nodes/registry"
import type { AutomationGraph, NodeRun } from "../types"
import { buildExpressionContext, forLog, makeEvaluate, resolveNodeParameters } from "./run-node"

export function validateAttachments(graph: AutomationGraph): string[] {
  const issues: string[] = []
  const byId = new Map(graph.nodes.map((node) => [node.id, node]))
  const owners = new Set<string>()
  const counts = new Map<string, number>()
  for (const { source, target, port } of graph.attachments ?? []) {
    const child = byId.get(source)
    const root = byId.get(target)
    const kinds = attachmentKindsOf(child && getNode(child.type))
    const input = root && getNode(root.type)?.attachmentPorts?.find((entry) => entry.id === port)
    if (!child || !root || source === target || !input || !kinds.includes(input.kind)) {
      issues.push(`Node "${root?.name ?? target}": attachment "${child?.name ?? source}" is incompatible with port "${port}"`)
      continue
    }
    if (owners.has(source)) issues.push(`Node "${child.name}" can attach to only one port`)
    owners.add(source)
    const key = JSON.stringify([target, port])
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }

  for (const node of graph.nodes) {
    const definition = getNode(node.type)
    if (attachmentKindsOf(definition).length) {
      if (!owners.has(node.id)) issues.push(`Node "${node.name}" needs an attachment connection`)
      if (node.options || node.pinned || node.on_error) issues.push(`Node "${node.name}": the cluster root controls retries, errors and pinned data`)
    }
    const legacy = definition?.usesEmbeddedAttachments?.(node.parameters ?? {}) ?? false
    for (const port of definition?.attachmentPorts ?? []) {
      const count = counts.get(JSON.stringify([node.id, port.id])) ?? 0
      if (legacy && count) issues.push(`Node "${node.name}": remove embedded cluster settings before attaching nodes`)
      if ((!legacy && count < port.min) || (port.max !== undefined && count > port.max)) {
        issues.push(`Node "${node.name}": port "${port.label}" requires ${port.min === port.max ? port.min : `at least ${port.min}`} attachment(s)`)
      }
    }
  }
  for (const { source, target } of graph.connections) {
    for (const id of [source, target]) {
      const node = byId.get(id)
      if (node && attachmentKindsOf(getNode(node.type)).length) {
        issues.push(`Node "${node.name}" needs an attachment port instead of a main flow connection`)
      }
    }
  }
  // Each attachment has at most one consumer. Follow those links to reject cycles.
  const parents = new Map((graph.attachments ?? []).map(({ source, target }) => [source, target]))
  for (const start of parents.keys()) {
    let id: string | undefined = start
    const visited = new Set<string>()
    while (id && parents.has(id)) {
      if (visited.has(id)) return [...issues, "Attachment connections cannot contain a cycle"]
      visited.add(id)
      id = parents.get(id)
    }
  }
  return issues
}

type AttachmentContext = Pick<NodeExecuteArgs, "container" | "trigger" | "signal"> & {
  graph: AutomationGraph
  parentId: string
  automation: NodeExecuteArgs["automation"] & { variables?: Record<string, unknown> | null }
  runId: string
  now: Date
  outputsByName: Record<string, unknown>
  session: CredentialSession
  limits?: Partial<EvaluationLimits>
  log(entry: NodeRun): Promise<unknown> | void
}

export function attachmentRunner(context: AttachmentContext): NodeExecuteArgs["runAttachments"] {
  const bindings = context.graph.attachments?.filter(({ target }) => target === context.parentId)
  if (!bindings?.length) return undefined
  return async (port, input, options) => {
    const results: { node_name: string; output: unknown }[] = []
    const named = (binding: { source: string }) => !options?.node_name || context.graph.nodes.find(({ id }) => id === binding.source)?.name === options.node_name
    const selected = bindings.filter((entry) => entry.port === port && named(entry))
    if (options?.node_name && !selected.length) throw new Error(`No node named "${options.node_name}" is attached to port "${port}"`)
    const log = (entry: NodeRun) => options?.silent ? undefined : context.log(entry)
    for (const binding of selected) {
      context.signal?.throwIfAborted()
      const node = context.graph.nodes.find(({ id }) => id === binding.source)!
      const definition = getNode(node.type)!
      const base = {
        node_id: node.id, node_name: node.name, node_type: node.type,
        parent_node_id: context.parentId, started_at: new Date().toISOString(), input: forLog(input),
      }
      try {
        const expressions = buildExpressionContext({
          ...context, input, credentials: await context.session.forSettings(node.parameters),
        })
        const result = await definition.execute({
          parameters: resolveNodeParameters(definition, node.parameters ?? {}, expressions, context.limits),
          input, automation: context.automation, trigger: context.trigger,
          run_id: context.runId, container: context.container, credentials: context.session, signal: context.signal,
          evaluate: makeEvaluate(expressions, context.limits),
          runAttachments: attachmentRunner({ ...context, parentId: node.id }),
        })
        results.push({ node_name: node.name, output: result.output })
        await log(context.session.redact({
          ...base, status: "success", branch: result.branch ?? "main",
          output: forLog(result.output), logs: result.logs, finished_at: new Date().toISOString(),
        }))
      } catch (error) {
        const message = context.session.redact((error as Error)?.message ?? String(error))
        await log(context.session.redact({
          ...base, status: context.signal?.aborted ? "canceled" : "failed",
          error: message, finished_at: new Date().toISOString(),
        }))
        throw new Error(`Attachment "${node.name}" failed: ${message}`)
      }
    }
    return results
  }
}
