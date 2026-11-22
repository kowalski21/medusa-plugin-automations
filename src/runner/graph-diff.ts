import type { AutomationConnection, AutomationGraph, AutomationNode } from "../types"

export type GraphDiff = {
  added_nodes: string[]
  removed_nodes: string[]
  /** Nodes with the same id whose name, type, settings or options differ. */
  changed_nodes: string[]
  added_connections: number
  removed_connections: number
}

const canonical = (value: unknown): unknown =>
  Array.isArray(value)
    ? value.map(canonical)
    : value && typeof value === "object"
      ? Object.fromEntries(
          Object.entries(value as Record<string, unknown>)
            .filter(([, v]) => v !== undefined)
            .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
            .map(([k, v]) => [k, canonical(v)])
        )
      : value

const sameNode = (a: AutomationNode, b: AutomationNode) =>
  JSON.stringify(canonical(a)) === JSON.stringify(canonical(b))

const connectionKey = (c: AutomationConnection) => `${c.source}->${c.target}:${c.output ?? "main"}`

/** What changed from one version of a graph to the next. `from` null means a first version. */
export function diffGraphs(from: AutomationGraph | null, to: AutomationGraph): GraphDiff {
  const before = new Map((from?.nodes ?? []).map((n) => [n.id, n]))
  const after = new Map(to.nodes.map((n) => [n.id, n]))

  const edgeKeys = (graph: AutomationGraph | null) => new Set([
    ...(graph?.connections ?? []).map(connectionKey),
    ...(graph?.attachments ?? []).map(({ source, target, port }) => JSON.stringify([source, target, port])),
  ])
  const connectionsBefore = edgeKeys(from)
  const connectionsAfter = edgeKeys(to)

  return {
    added_nodes: to.nodes.filter((n) => !before.has(n.id)).map((n) => n.name),
    removed_nodes: [...before.values()].filter((n) => !after.has(n.id)).map((n) => n.name),
    changed_nodes: to.nodes
      .filter((n) => before.has(n.id) && !sameNode(before.get(n.id)!, n))
      .map((n) => n.name),
    added_connections: [...connectionsAfter].filter((k) => !connectionsBefore.has(k)).length,
    removed_connections: [...connectionsBefore].filter((k) => !connectionsAfter.has(k)).length,
  }
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`

/** A one-line summary such as "+1 node, 2 changed, −1 connection"; empty when nothing changed. */
export function describeDiff(diff: GraphDiff): string {
  const parts: string[] = []
  if (diff.added_nodes.length) parts.push(`+${plural(diff.added_nodes.length, "node")}`)
  if (diff.removed_nodes.length) parts.push(`−${plural(diff.removed_nodes.length, "node")}`)
  if (diff.changed_nodes.length) parts.push(`${diff.changed_nodes.length} changed`)
  if (diff.added_connections) parts.push(`+${plural(diff.added_connections, "connection")}`)
  if (diff.removed_connections) parts.push(`−${plural(diff.removed_connections, "connection")}`)
  return parts.join(", ")
}
