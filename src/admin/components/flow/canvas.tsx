import {
  Background,
  Controls,
  MarkerType,
  ReactFlow,
  useReactFlow,
  type Connection,
  type Edge,
  type NodeChange,
} from "@xyflow/react"
import "@xyflow/react/dist/style.css"
import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import type { NodeRun } from "../../../types"
import type { Automation, NodeTypeInfo, WorkflowInfo } from "../../lib/api"
import { outputsOf } from "../../../nodes/outputs"
import { TRIGGER_TYPE } from "../../lib/graph-edit"
import { edgeKey, layoutGraph } from "../../lib/layout"
import { inFlight, latestByNode, nodeState, runCounts, wasTaken } from "../../lib/run-status"
import { FLOW_CSS, FlowEdge } from "./flow-edge"
import { CardNode, NodeCard, describeNode, describeTrigger } from "./node-card"

const nodeTypes = { automation: NodeCard }
const edgeTypes = { flow: FlowEdge }

export const PALETTE_MIME = "application/x-automation-node"

export type Positions = Record<string, { x: number; y: number }>

/** What the editor can do on the canvas. Leave out to show the graph read-only. */
export type EditHandlers = {
  onMove: (id: string, position: { x: number; y: number }) => void
  onConnect: (connection: { source: string; target: string; output: string }) => void
  onDeleteNodes: (ids: string[]) => void
  onDeleteConnections: (keys: string[]) => void
  /** A palette item was dropped; the position is in canvas coordinates. */
  onDrop: (item: { type: string; label: string }, position: { x: number; y: number }) => void
}

type Props = {
  automation: Automation
  /** Node log of the selected run; undefined shows the graph alone. */
  nodeRuns?: NodeRun[]
  nodeInfo: Map<string, NodeTypeInfo>
  workflowInfo: Map<string, WorkflowInfo>
  selectedId: string | null
  onSelect: (id: string | null) => void
  /** Saved positions; nodes without one are laid out automatically. */
  positions?: Positions
  /** Problems from the server, by node id. */
  errors?: Map<string, string[]>
  edit?: EditHandlers
  /** Status of the run drawn over the graph; a running one pulses where it is. */
  runStatus?: string
  /** When the run's wait node resumes it, while the run is waiting. */
  waitingUntil?: string | null
}

const isDark = () =>
  typeof document !== "undefined" && document.documentElement.classList.contains("dark")

export function AutomationCanvas({
  automation,
  nodeRuns,
  nodeInfo,
  workflowInfo,
  selectedId,
  onSelect,
  positions,
  errors,
  edit,
  runStatus,
  waitingUntil,
}: Props) {
  const { graph } = automation
  const flow = useReactFlow()

  // bring a newly added node into view
  const nodeCount = useRef(graph.nodes.length)
  useEffect(() => {
    if (edit && graph.nodes.length > nodeCount.current) {
      requestAnimationFrame(() => flow.fitView({ padding: 0.2, maxZoom: 1, duration: 250 }))
    }
    nodeCount.current = graph.nodes.length
  }, [graph.nodes.length, edit, flow])

  // The canvas is controlled, so which wire is selected is kept here; without it a click
  // on a wire selects nothing and there is nothing for Backspace to delete.
  const [selectedEdge, setSelectedEdge] = useState<string | null>(null)
  useEffect(() => {
    if (!edit) setSelectedEdge(null)
  }, [edit])

  const layout = useMemo(() => layoutGraph(graph), [graph])
  const latest = useMemo(() => (nodeRuns ? latestByNode(nodeRuns) : undefined), [nodeRuns])
  const counts = useMemo(() => (nodeRuns ? runCounts(nodeRuns) : undefined), [nodeRuns])

  const live = useMemo(
    () =>
      runStatus === "running" && latest
        ? inFlight(graph.connections, graph.nodes.map((n) => n.id), latest)
        : undefined,
    [runStatus, latest, graph]
  )

  const nodes = useMemo<CardNode[]>(
    () =>
      graph.nodes.map((node) => {
        const workflow = workflowInfo.get(node.type)
        const info = nodeInfo.get(node.type)
        return {
          id: node.id,
          type: "automation",
          position: positions?.[node.id] ?? layout.positions[node.id] ?? { x: 0, y: 0 },
          // keep what the canvas measured, so rebuilding the cards never hides them
          measured: flow.getInternalNode(node.id)?.measured,
          // the canvas is controlled: Delete only removes nodes it is told are selected
          selected: Boolean(edit) && node.id === selectedId,
          draggable: Boolean(edit),
          connectable: Boolean(edit),
          deletable: node.type !== TRIGGER_TYPE,
          data: {
            node,
            title: node.name,
            subtitle: node.type === TRIGGER_TYPE ? describeTrigger(automation) : describeNode(node) ?? workflow?.label ?? null,
            outputs: outputsOf({ outputs: info?.outputs, outputsFrom: info?.outputs_from }, node.parameters),
            state: nodeState(node.id, latest),
            unreachable: !edit && layout.unreachable.has(node.id),
            canRollback: Boolean(workflow?.can_rollback),
            runs: counts?.get(node.id) ?? 0,
            durable: automation.execution_mode === "durable",
            selected: node.id === selectedId,
            errors: errors?.get(node.id),
            editable: Boolean(edit),
            waitingUntil: runStatus === "waiting" ? waitingUntil : null,
            pulsing: live?.nodes.has(node.id) || (nodeState(node.id, latest) === "waiting" && (runStatus === "running" || runStatus === "waiting")),
          },
        }
      }),
    [graph, layout, positions, latest, counts, nodeInfo, workflowInfo, selectedId, errors, edit, automation.execution_mode, live, flow, runStatus, waitingUntil]
  )

  const edges = useMemo<Edge[]>(
    () =>
      graph.connections.map((connection) => {
        const taken = wasTaken(connection, latest)
        const output = connection.output ?? "main"
        const loop = layout.backEdges.has(edgeKey(connection))
        const flowing = live?.edges.has(connection) ?? false
        const chosen = Boolean(edit) && selectedEdge === edgeKey(connection)
        const color = chosen
          ? "var(--bg-interactive, #3b82f6)"
          : flowing
          ? "var(--tag-orange-icon, #f59e0b)"
          : taken
            ? "var(--tag-green-icon, #10b981)"
            : "var(--fg-muted, #a1a1aa)"
        return {
          id: edgeKey(connection),
          source: connection.source,
          target: connection.target,
          sourceHandle: output,
          label: output === "main" ? undefined : output,
          type: "flow", // cubic Bézier, 
          selected: edit ? selectedEdge === edgeKey(connection) : false,
          data: {
            taken,
            flowing,
            onDelete: edit ? () => edit.onDeleteConnections([edgeKey(connection)]) : undefined,
          },
          deletable: Boolean(edit),
          markerEnd: { type: MarkerType.ArrowClosed, color },
          style: {
            stroke: color,
            strokeWidth: chosen ? 3 : taken || flowing ? 2.5 : 1.5,
            strokeDasharray: loop ? "6 4" : undefined,
            opacity: latest && !taken && !flowing ? 0.35 : 1,
          },
          labelStyle: { fontSize: 11, fill: "var(--fg-subtle, #71717a)" },
          labelBgStyle: { fill: "var(--bg-base, #fff)" },
        }
      }),
    [graph, layout, latest, edit, live, selectedEdge]
  )

  const onNodesChange = useCallback(
    (changes: NodeChange[]) => {
      for (const change of changes) {
        if (change.type === "position" && change.position) {
          edit?.onMove(change.id, change.position)
        }
      }
    },
    [edit]
  )

  const onConnect = useCallback(
    (connection: Connection) => {
      if (connection.source && connection.target) {
        edit?.onConnect({
          source: connection.source,
          target: connection.target,
          output: connection.sourceHandle ?? "main",
        })
      }
    },
    [edit]
  )

  return (
    <ReactFlow
      nodes={nodes}
      edges={edges}
      nodeTypes={nodeTypes}
      edgeTypes={edgeTypes}
      colorMode={isDark() ? "dark" : "light"}
      nodesDraggable={Boolean(edit)}
      nodesConnectable={Boolean(edit)}
      edgesFocusable={Boolean(edit)}
      deleteKeyCode={edit ? ["Backspace", "Delete"] : null}
      onNodesChange={edit ? onNodesChange : undefined}
      onConnect={edit ? onConnect : undefined}
      onNodesDelete={edit ? (deleted) => edit.onDeleteNodes(deleted.map((n) => n.id)) : undefined}
      onEdgesDelete={edit ? (deleted) => edit.onDeleteConnections(deleted.map((e) => e.id)) : undefined}
      onDragOver={
        edit
          ? (event) => {
              event.preventDefault()
              event.dataTransfer.dropEffect = "move"
            }
          : undefined
      }
      onDrop={
        edit
          ? (event) => {
              event.preventDefault()
              const raw = event.dataTransfer.getData(PALETTE_MIME)
              if (!raw) {
                return
              }
              const item = JSON.parse(raw) as { type: string; label: string }
              const at = flow.screenToFlowPosition({ x: event.clientX, y: event.clientY })
              // the drop point is where the card's middle goes
              edit.onDrop(item, { x: at.x - 120, y: at.y - 40 })
            }
          : undefined
      }
      fitView
      fitViewOptions={{ padding: 0.2, maxZoom: 1 }}
      minZoom={0.2}
      onEdgeClick={edit ? (_, edge) => { setSelectedEdge(edge.id); onSelect(null) } : undefined}
      onNodeClick={(_, node) => { setSelectedEdge(null); onSelect(node.id) }}
      onPaneClick={() => { setSelectedEdge(null); onSelect(null) }}
    >
      <style>{FLOW_CSS}</style>
      <Background />
      <Controls showInteractive={false} />
    </ReactFlow>
  )
}
