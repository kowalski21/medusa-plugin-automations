import type { AutomationAttachment, AutomationConnection, AutomationGraph, AutomationNode } from "../../types"
import { edgeKey } from "./layout"

export const TRIGGER_TYPE = "trigger"

const slug = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 40) || "node"

/** `base`, or `base_2`, `base_3` … until nothing else in the graph has it. */
function unique(base: string, taken: Set<string>, separator: string): string {
  if (!taken.has(base)) {
    return base
  }
  for (let n = 2; ; n++) {
    const candidate = `${base}${separator}${n}`
    if (!taken.has(candidate)) {
      return candidate
    }
  }
}

export const uniqueId = (graph: AutomationGraph, base: string) =>
  unique(slug(base), new Set(graph.nodes.map((n) => n.id)), "_")

export const uniqueName = (graph: AutomationGraph, base: string) =>
  unique(base, new Set(graph.nodes.map((n) => n.name)), " ")

/** The node type a workflow node starts as: no settings yet. */
export function addNode(
  graph: AutomationGraph,
  { type, label }: { type: string; label: string }
): { graph: AutomationGraph; node: AutomationNode } {
  const node: AutomationNode = {
    id: uniqueId(graph, type.replace(/^workflow:/, "")),
    name: uniqueName(graph, label),
    type,
    parameters: {},
  }
  return { graph: { ...graph, nodes: [...graph.nodes, node] }, node }
}

/** Removes nodes and every connection that touched them. The trigger stays. */
export function removeNodes(graph: AutomationGraph, ids: string[]): AutomationGraph {
  const gone = new Set(
    ids.filter((id) => graph.nodes.find((n) => n.id === id)?.type !== TRIGGER_TYPE)
  )
  // Deleting a root also deletes the capabilities attached beneath it.
  let size = 0
  while (size !== gone.size) {
    size = gone.size
    for (const { source, target } of graph.attachments ?? []) {
      if (gone.has(target)) gone.add(source)
    }
  }
  if (!gone.size) {
    return graph
  }
  return {
    ...graph,
    nodes: graph.nodes.filter((n) => !gone.has(n.id)),
    connections: graph.connections.filter((c) => !gone.has(c.source) && !gone.has(c.target)),
    ...(graph.attachments ? { attachments: graph.attachments.filter((c) => !gone.has(c.source) && !gone.has(c.target)) } : {}),
  }
}

export const attachmentKey = ({ source, target, port }: AutomationAttachment) =>
  JSON.stringify(["attachment", source, target, port])

export function removeConnections(graph: AutomationGraph, keys: string[]): AutomationGraph {
  const gone = new Set(keys)
  return {
    ...graph,
    connections: graph.connections.filter((c) => !gone.has(edgeKey(c))),
    ...(graph.attachments ? { attachments: graph.attachments.filter((c) => !gone.has(attachmentKey(c))) } : {}),
  }
}

/** Why a connection cannot be made, or null when it can. */
export function connectionProblem(
  graph: AutomationGraph,
  connection: AutomationConnection
): string | null {
  const target = graph.nodes.find((n) => n.id === connection.target)
  if (!graph.nodes.some((n) => n.id === connection.source) || !target) {
    return "Unknown node"
  }
  if (connection.source === connection.target) {
    return "A node cannot connect to itself"
  }
  if (target.type === TRIGGER_TYPE) {
    return "The trigger cannot have incoming connections"
  }
  const key = edgeKey(connection)
  if (graph.connections.some((c) => edgeKey(c) === key)) {
    return "Already connected"
  }
  return null
}

export function addConnection(
  graph: AutomationGraph,
  connection: AutomationConnection
): AutomationGraph {
  if (connectionProblem(graph, connection)) {
    return graph
  }
  const output = connection.output && connection.output !== "main" ? connection.output : undefined
  return {
    ...graph,
    connections: [
      ...graph.connections,
      { source: connection.source, target: connection.target, ...(output ? { output } : {}) },
    ],
  }
}

export function updateNode(
  graph: AutomationGraph,
  id: string,
  patch: Partial<Omit<AutomationNode, "id">>
): AutomationGraph {
  return { ...graph, nodes: graph.nodes.map((n) => (n.id === id ? { ...n, ...patch } : n)) }
}

const canonical = (value: unknown): unknown =>
  Array.isArray(value)
    ? value.map(canonical)
    : value && typeof value === "object"
      ? Object.fromEntries(
          Object.entries(value as Record<string, unknown>)
            .filter(([, v]) => v !== undefined)
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([k, v]) => [k, canonical(v)])
        )
      : value

/** True when two graphs mean the same, whatever the key order. */
export const sameGraph = (a: AutomationGraph, b: AutomationGraph) =>
  JSON.stringify(canonical(a)) === JSON.stringify(canonical(b))

export type GraphProblems = {
  byNode: Map<string, string[]>
  general: string[]
}

/**
 * Splits the server's validation message ("a; b; c") and attaches each
 * problem to the node it names, so it can be shown on that node.
 */
export function splitProblems(message: string, graph: AutomationGraph): GraphProblems {
  const byNode = new Map<string, string[]>()
  const general: string[] = []
  const lookup = new Map<string, string>()
  for (const node of graph.nodes) {
    lookup.set(node.name, node.id)
    lookup.set(node.id, node.id)
  }

  for (const problem of message.split("; ").map((p) => p.trim()).filter(Boolean)) {
    const quoted = [...problem.matchAll(/"([^"]+)"/g)].map((m) => m[1])
    const id = quoted.map((q) => lookup.get(q)).find(Boolean)
    // a problem about a connection names its nodes too, but is not about one
    if (id && !/^Connection /.test(problem)) {
      byNode.set(id, [...(byNode.get(id) ?? []), problem])
    } else {
      general.push(problem)
    }
  }
  return { byNode, general }
}
