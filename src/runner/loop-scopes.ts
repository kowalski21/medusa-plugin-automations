import { getNode } from "../nodes/registry"
import { outputsOf } from "../nodes/outputs"
import type { AutomationGraph } from "../types"

const NODE_REFERENCE = /\$\(\s*(?:'([^']*)'|"([^"]*)")\s*\)/g

/** Names used as `$('Name')` anywhere in a node's settings. */
function referencedNames(parameters: unknown): string[] {
  let text: string
  try { text = JSON.stringify(parameters ?? {}) } catch { return [] }
  // JSON escapes the double quotes of a double-quoted reference
  return [...text.replace(/\\"/g, '"').matchAll(NODE_REFERENCE)].map((match) => match[1] ?? match[2])
}

/** A durable loop has an explicit terminal boundary, and its body becomes a child workflow. */
export function loopScopes(graph: AutomationGraph): {
  parent: AutomationGraph
  bodies: Map<string, AutomationGraph>
  errors: string[]
} {
  const errors: string[] = []
  const bodies = new Map<string, AutomationGraph>()
  const owned = new Map<string, string>()
  const byId = new Map(graph.nodes.map((node) => [node.id, node]))
  const childIds = new Set(graph.attachments?.map(({ source }) => source))
  const includeAttachments = (scope: AutomationGraph): AutomationGraph => {
    if (!graph.attachments?.length) return scope
    const ids = new Set(scope.nodes.map(({ id }) => id))
    const children = new Map<string, string[]>()
    for (const { source, target } of graph.attachments) {
      const sources = children.get(target) ?? []
      sources.push(source)
      children.set(target, sources)
    }
    const queue = [...ids]
    for (let i = 0; i < queue.length; i++) {
      for (const child of children.get(queue[i]) ?? []) {
        if (ids.has(child)) continue
        ids.add(child)
        queue.push(child)
        const node = byId.get(child)
        if (node) scope.nodes.push(node)
      }
    }
    return { ...scope, attachments: graph.attachments.filter(({ source, target }) => ids.has(source) && ids.has(target)) }
  }
  const trigger = graph.nodes.find((node) => node.type === "trigger")
  for (const loop of graph.nodes.filter((node) => node.type === "loop")) {
    const entries = graph.connections.filter((wire) => wire.source === loop.id && wire.output === "loop")
    const body = new Set<string>()
    const queue = entries.map((wire) => wire.target)
    while (queue.length) {
      const id = queue.pop()!
      if (body.has(id)) continue
      const node = byId.get(id)
      if (!node) continue
      body.add(id)
      if (node.type === "loop") {
        errors.push(`Loop "${loop.name}": nested loops and return wires are not supported in durable mode; finish the body with Loop end`)
        continue
      }
      if (node.type !== "loop_end") queue.push(...graph.connections.filter((wire) => wire.source === id).map((wire) => wire.target))
    }
    const ends = [...body].filter((id) => byId.get(id)?.type === "loop_end")
    if (!entries.length || ends.length !== 1) errors.push(`Loop "${loop.name}" needs a body connected to exactly one Loop end`)
    for (const id of body) {
      if (owned.has(id) && owned.get(id) !== loop.id) errors.push(`Node "${byId.get(id)!.name}" belongs to more than one loop body`)
      owned.set(id, loop.id)
      const node = byId.get(id)!
      if (node.type === "loop_end") continue
      for (const name of new Set(referencedNames(node.parameters))) {
        const target = graph.nodes.find((candidate) => candidate.name === name)
        if (target && target.type !== "trigger" && !body.has(target.id)) {
          errors.push(`Loop "${loop.name}": "${node.name}" reads $('${name}'), which is outside the loop body and does not exist inside an iteration; put the value in each item before the loop`)
        }
      }
      const definition = getNode(node.type)
      if (!definition) continue
      const outputs = outputsOf(definition, node.parameters, node.on_error)
      if (!outputs.length) errors.push(`Loop "${loop.name}": "${node.name}" must continue to Loop end`)
      for (const output of outputs) {
        if (!graph.connections.some((wire) => wire.source === id && (wire.output ?? "main") === output && body.has(wire.target))) {
          errors.push(`Loop "${loop.name}": output "${output}" of "${node.name}" must reach Loop end`)
        }
      }
    }
    for (const wire of graph.connections) {
      if (body.has(wire.target) && !body.has(wire.source) && !(wire.source === loop.id && wire.output === "loop")) {
        errors.push(`Loop "${loop.name}": connections cannot enter its body from outside`)
      }
      if (body.has(wire.source) && !body.has(wire.target)) errors.push(`Loop "${loop.name}": connections cannot leave its body; use its done output`)
    }
    const reachesEnd = new Set(ends)
    let changed = true
    while (changed) {
      changed = false
      for (const wire of graph.connections) {
        if (body.has(wire.source) && reachesEnd.has(wire.target) && !reachesEnd.has(wire.source)) {
          reachesEnd.add(wire.source)
          changed = true
        }
      }
    }
    if ([...body].some((id) => !reachesEnd.has(id))) errors.push(`Every path in loop "${loop.name}" must reach Loop end`)
    if (trigger) bodies.set(loop.id, includeAttachments({
      nodes: [trigger, ...graph.nodes.filter((node) => body.has(node.id))],
      connections: [
        ...entries.map((wire) => ({ source: trigger.id, target: wire.target })),
        ...graph.connections.filter((wire) => body.has(wire.source) && body.has(wire.target)),
      ],
    }))
  }
  for (const node of graph.nodes) {
    if (node.type === "loop_end" && !owned.has(node.id)) errors.push(`Loop end "${node.name}" must belong to a loop body`)
  }
  return {
    errors, bodies,
    parent: includeAttachments({
      nodes: graph.nodes.filter((node) => !owned.has(node.id) && !childIds.has(node.id)),
      connections: graph.connections.filter((wire) => !owned.has(wire.source) && !owned.has(wire.target)),
    }),
  }
}
