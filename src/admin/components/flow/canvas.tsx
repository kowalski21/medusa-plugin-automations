import {
  Background,
  Controls,
  MarkerType,
  MiniMap,
  Panel,
  ReactFlow,
  SelectionMode,
  useReactFlow,
  useStore,
  type Connection,
  type Edge,
  type NodeChange,
} from "@xyflow/react"
import "@xyflow/react/dist/style.css"
import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { Button } from "@medusajs/ui"
import type { NodeRun } from "../../../types"
import { isNoteId, NOTE_STYLE, type Note } from "../../lib/notes"
import type { Automation, NodeTypeInfo, WorkflowInfo } from "../../lib/api"
import { outputsOf } from "../../../nodes/outputs"
import { TRIGGER_TYPE } from "../../lib/graph-edit"
import { edgeKey, layoutGraph } from "../../lib/layout"
import { inFlight, latestByNode, nodeState, runCounts, wasTaken } from "../../lib/run-status"
import { FLOW_CSS, FlowEdge } from "./flow-edge"
import { CardNode, NodeCard, describeNode, describeTrigger, kindColor } from "./node-card"
import { NoteCard, type NoteNode } from "./note-card"

const nodeTypes = { automation: NodeCard, note: NoteCard }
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
  /** A drag (or a resize) of nodes or notes is about to change them; the point to undo back to. */
  onDragStart: () => void
  onAddNote: (position: { x: number; y: number }) => void
  onNoteChange: (id: string, patch: Partial<Omit<Note, "id">>) => void
  onUndo: () => void
  onRedo: () => void
  canUndo: boolean
  canRedo: boolean
}

type Props = {
  automation: Automation
  /** Node log of the selected run; undefined shows the graph alone. */
  nodeRuns?: NodeRun[]
  nodeInfo: Map<string, NodeTypeInfo>
  workflowInfo: Map<string, WorkflowInfo>
  /** Ids of the selected nodes and notes. */
  selectedIds: string[]
  onSelectIds: (ids: string[]) => void
  notes?: Note[]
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
  selectedIds,
  onSelectIds,
  notes,
  positions,
  errors,
  edit,
  runStatus,
  waitingUntil,
}: Props) {
  const { graph } = automation
  const flow = useReactFlow()
  const chosen = useMemo(() => new Set(selectedIds), [selectedIds])
  const paneWidth = useStore((s) => s.width)
  const paneHeight = useStore((s) => s.height)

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

  const noteNodes = useMemo<NoteNode[]>(
    () =>
      (notes ?? []).map((note) => ({
        id: note.id,
        type: "note",
        position: { x: note.x, y: note.y },
        width: note.w,
        height: note.h,
        zIndex: -1,
        selected: Boolean(edit) && chosen.has(note.id),
        selectable: Boolean(edit),
        draggable: Boolean(edit),
        connectable: false,
        deletable: Boolean(edit),
        data: { note, editable: Boolean(edit), onChange: (patch) => edit?.onNoteChange(note.id, patch) },
      })),
    [notes, edit, chosen]
  )

  const nodes = useMemo<(CardNode | NoteNode)[]>(
    () => [
      ...noteNodes,
      ...graph.nodes.map((node): CardNode => {
        const workflow = workflowInfo.get(node.type)
        const info = nodeInfo.get(node.type)
        return {
          id: node.id,
          type: "automation",
          position: positions?.[node.id] ?? layout.positions[node.id] ?? { x: 0, y: 0 },
          // keep what the canvas measured, so rebuilding the cards never hides them
          measured: flow.getInternalNode(node.id)?.measured,
          // the canvas is controlled: Delete only removes nodes it is told are selected
          selected: Boolean(edit) && chosen.has(node.id),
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
            selected: chosen.has(node.id),
            errors: errors?.get(node.id),
            editable: Boolean(edit),
            waitingUntil: runStatus === "waiting" ? waitingUntil : null,
            pulsing: live?.nodes.has(node.id) || (nodeState(node.id, latest) === "waiting" && (runStatus === "running" || runStatus === "waiting")),
          },
        }
      }),
    ],
    [graph, layout, positions, latest, counts, nodeInfo, workflowInfo, chosen, noteNodes, errors, edit, automation.execution_mode, live, flow, runStatus, waitingUntil]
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
      let selection: Set<string> | null = null
      for (const change of changes) {
        if (change.type === "position" && change.position) {
          edit?.onMove(change.id, change.position)
        } else if (change.type === "select") {
          selection ??= new Set(selectedIds)
          if (change.selected) selection.add(change.id)
          else selection.delete(change.id)
        } else if (change.type === "dimensions" && change.setAttributes && change.dimensions && isNoteId(change.id)) {
          // a note was resized by its handles
          edit?.onNoteChange(change.id, { w: Math.round(change.dimensions.width), h: Math.round(change.dimensions.height) })
        }
      }
      if (selection) onSelectIds([...selection])
    },
    [edit, selectedIds, onSelectIds]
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
      onNodeDragStart={edit ? () => edit.onDragStart() : undefined}
      selectionKeyCode={edit ? "Shift" : null}
      selectionMode={SelectionMode.Partial}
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
      onEdgeClick={edit ? (_, edge) => { setSelectedEdge(edge.id); onSelectIds([]) } : undefined}
      onNodeClick={(event, node) => {
        setSelectedEdge(null)
        // clicking with Shift, Ctrl or Cmd adds to the selection, which the canvas reports itself
        if (!(event.shiftKey || event.metaKey || event.ctrlKey) && !isNoteId(node.id)) onSelectIds([node.id])
        else if (!edit && !isNoteId(node.id)) onSelectIds([node.id])
      }}
      onPaneClick={() => { setSelectedEdge(null); onSelectIds([]) }}
    >
      <style>{FLOW_CSS}</style>
      <Background />
      <Controls showInteractive={false} />
      <MiniMap
        pannable
        zoomable
        nodeStrokeWidth={2}
        nodeColor={(node) =>
          node.type === "note"
            ? NOTE_STYLE[(node.data as { note: Note }).note.color].dot
            : kindColor((node.data as { node: { type: string } }).node.type)
        }
        style={{ width: 150, height: 100 }}
      />
      {edit && (
        <Panel position="top-left" style={{ display: "flex", gap: 6 }}>
          <Button size="small" variant="secondary" disabled={!edit.canUndo} onClick={edit.onUndo} title="Undo (Ctrl/Cmd+Z)">Undo</Button>
          <Button size="small" variant="secondary" disabled={!edit.canRedo} onClick={edit.onRedo} title="Redo (Shift+Ctrl/Cmd+Z)">Redo</Button>
          <Button
            size="small"
            variant="secondary"
            title="Add a sticky note"
            onClick={() => {
              const { x, y, zoom } = flow.getViewport()
              edit.onAddNote({ x: (-x + paneWidth / 2) / zoom - 110, y: (-y + paneHeight / 2) / zoom - 70 })
            }}
          >
            Add note
          </Button>
        </Panel>
      )}
    </ReactFlow>
  )
}
