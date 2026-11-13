import type { AutomationConnection, NodeRun } from "../../types"

export type NodeState =
  /** No run selected. */
  | "idle"
  | "success"
  | "failed"
  | "waiting"
  | "canceled"
  /** A run is selected and this node did not run in it. */
  | "skipped"

/** The latest entry per node: a node in a loop can run more than once. */
export function latestByNode(items: NodeRun[]): Map<string, NodeRun> {
  const latest = new Map<string, NodeRun>()
  for (const item of items) {
    latest.set(item.node_id, item)
  }
  return latest
}

export function runCounts(items: NodeRun[]): Map<string, number> {
  const counts = new Map<string, number>()
  for (const item of items) {
    counts.set(item.node_id, (counts.get(item.node_id) ?? 0) + 1)
  }
  return counts
}

export function nodeState(
  nodeId: string,
  latest: Map<string, NodeRun> | undefined
): NodeState {
  if (!latest) {
    return "idle"
  }
  return latest.get(nodeId)?.status ?? "skipped"
}

/**
 * Whether the run went along a connection: its source ran and left through
 * the connection's output, and its target ran too.
 */
export function wasTaken(
  connection: AutomationConnection,
  latest: Map<string, NodeRun> | undefined
): boolean {
  if (!latest) {
    return false
  }
  const source = latest.get(connection.source)
  return Boolean(
    source &&
      source.status === "success" &&
      (source.branch ?? "main") === (connection.output ?? "main") &&
      latest.has(connection.target)
  )
}

export function duration(run: Pick<NodeRun, "started_at" | "finished_at">): string | null {
  const ms = Date.parse(run.finished_at) - Date.parse(run.started_at)
  if (!Number.isFinite(ms) || ms < 0) {
    return null
  }
  return ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`
}

/**
 * Where an unfinished run is now: the wires it left a finished node by whose
 * target has not run yet (the target stays idle until it is reached). With
 * nothing finished yet the trigger is the node being run.
 */
export function inFlight(
  connections: AutomationConnection[],
  nodeIds: string[],
  latest: Map<string, NodeRun> | undefined
): { edges: Set<AutomationConnection>; nodes: Set<string> } {
  const edges = new Set<AutomationConnection>()
  const nodes = new Set<string>()
  if (!latest) {
    return { edges, nodes }
  }
  for (const connection of connections) {
    const source = latest.get(connection.source)
    if (
      source?.status === "success" &&
      (source.branch ?? "main") === (connection.output ?? "main") &&
      !latest.has(connection.target)
    ) {
      edges.add(connection)
    }
  }
  if (latest.size === 0) {
    const targets = new Set(connections.map((c) => c.target))
    for (const id of nodeIds) {
      if (!targets.has(id)) nodes.add(id)
    }
  }
  return { edges, nodes }
}
