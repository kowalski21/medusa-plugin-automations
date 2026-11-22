import type { AutomationConnection, AutomationGraph } from "../../types"

/** The node is an icon tile; its name and detail hang below it, outside this box. */
export const NODE_WIDTH = 72
export const NODE_HEIGHT = 72
export const INVENTORY_SYNC_ATTACHMENT_HEIGHT = 96
/** Room between tiles for the wire and the label under each tile. */
export const X_GAP = 120
const Y_GAP = 72

export type Layout = {
  positions: Record<string, { x: number; y: number }>
  /** Nodes the trigger cannot reach, so they never run. */
  unreachable: Set<string>
  /** Connections that point back to an earlier node (a loop). */
  backEdges: Set<string>
}

export const edgeKey = (connection: AutomationConnection) =>
  `${connection.source}->${connection.target}:${connection.output ?? "main"}`

/**
 * Places the nodes left to right in layers: a node sits one layer after the
 * last node that leads to it. The stored graph has no coordinates, so this
 * decides where everything goes. Loops are drawn but do not affect layers.
 */
export function layoutGraph(graph: AutomationGraph): Layout {
  const attachmentNodes = new Set(graph.attachments?.map(({ source }) => source))
  const ids = graph.nodes.filter(({ id }) => !attachmentNodes.has(id)).map(({ id }) => id)
  const known = new Set(ids)
  const connections = graph.connections.filter(
    (c) => known.has(c.source) && known.has(c.target)
  )

  const outgoing = new Map<string, AutomationConnection[]>()
  const incoming = new Map<string, number>()
  for (const id of ids) {
    outgoing.set(id, [])
    incoming.set(id, 0)
  }
  for (const c of connections) {
    outgoing.get(c.source)!.push(c)
    incoming.set(c.target, incoming.get(c.target)! + 1)
  }

  const trigger = graph.nodes.find((node) => node.type === "trigger")
  const roots = trigger
    ? [trigger.id]
    : ids.filter((id) => incoming.get(id) === 0)

  // depth-first from the roots: an edge to a node on the current path is a loop
  const backEdges = new Set<string>()
  const reachable = new Set<string>()
  const onPath = new Set<string>()
  const visit = (id: string) => {
    reachable.add(id)
    onPath.add(id)
    for (const c of outgoing.get(id)!) {
      if (onPath.has(c.target)) {
        backEdges.add(edgeKey(c))
      } else if (!reachable.has(c.target)) {
        visit(c.target)
      }
    }
    onPath.delete(id)
  }
  roots.forEach(visit)

  const forward = connections.filter(
    (c) =>
      !backEdges.has(edgeKey(c)) && reachable.has(c.source) && reachable.has(c.target)
  )

  // layer = longest path from a root, found by processing in topological order
  const layer = new Map<string, number>(ids.map((id) => [id, 0]))
  const pending = new Map<string, number>()
  for (const c of forward) {
    pending.set(c.target, (pending.get(c.target) ?? 0) + 1)
  }
  const queue = [...reachable].filter((id) => !pending.has(id))
  while (queue.length) {
    const id = queue.shift()!
    for (const c of forward.filter((f) => f.source === id)) {
      layer.set(c.target, Math.max(layer.get(c.target)!, layer.get(id)! + 1))
      const left = pending.get(c.target)! - 1
      pending.set(c.target, left)
      if (left === 0) {
        queue.push(c.target)
      }
    }
  }

  const unreachable = new Set(ids.filter((id) => !reachable.has(id)))
  const lastLayer = Math.max(0, ...[...reachable].map((id) => layer.get(id)!))
  for (const id of unreachable) {
    layer.set(id, lastLayer + 1)
  }

  // order inside a layer: near the average position of the parents
  const columns: string[][] = []
  for (const id of ids) {
    const column = (columns[layer.get(id)!] ??= [])
    column.push(id)
  }
  const order = new Map<string, number>()
  columns.forEach((column, index) => {
    if (!column) return
    if (index > 0) {
      const score = (id: string) => {
        const parents = forward.filter((c) => c.target === id).map((c) => order.get(c.source)!)
        return parents.length ? parents.reduce((a, b) => a + b, 0) / parents.length : Infinity
      }
      column.sort((a, b) => score(a) - score(b))
    }
    column.forEach((id, row) => order.set(id, row))
  })

  const parents = new Map<string, string[]>()
  for (const { source, target } of graph.attachments ?? []) {
    const children = parents.get(target) ?? []
    children.push(source)
    parents.set(target, children)
  }
  const clusterWidth = Math.max(0, ...[...parents.values()].map((children) => children.length * 150))
  const verticalSpacing = NODE_HEIGHT + Y_GAP + (parents.size ? 210 :
    graph.nodes.some((node) => node.type === "inventory_sync") ? INVENTORY_SYNC_ATTACHMENT_HEIGHT : 0)
  const tallest = Math.max(1, ...columns.map((column) => column?.length ?? 0))
  const positions: Layout["positions"] = {}
  columns.forEach((column, index) => {
    if (!column) return
    const offset = ((tallest - column.length) * verticalSpacing) / 2
    column.forEach((id, row) => {
      positions[id] = {
        x: index * Math.max(NODE_WIDTH + X_GAP, clusterWidth),
        y: offset + row * verticalSpacing,
      }
    })
  })

  const positionChildren = (id: string, visited: Set<string>) => {
    const root = positions[id]
    const children = parents.get(id) ?? []
    children.forEach((child, index) => {
      if (visited.has(child)) return
      visited.add(child)
      positions[child] = { x: root.x + (index - (children.length - 1) / 2) * 150, y: root.y + 168 }
      if (unreachable.has(id)) unreachable.add(child)
      positionChildren(child, visited)
    })
  }
  for (const id of ids) positionChildren(id, new Set([id]))
  return { positions, unreachable, backEdges }
}
