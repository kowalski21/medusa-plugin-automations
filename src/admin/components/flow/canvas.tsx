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
  type FinalConnectionState,
  type NodeChange,
} from "@xyflow/react"
import "@xyflow/react/dist/style.css"
import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { Button } from "@medusajs/ui"
import type { AutomationAttachment, NodeRun } from "../../../types"
import { isNoteId, NOTE_STYLE, type Note } from "../../lib/notes"
import { useLoopIterations, type Automation, type NodeTypeInfo, type WorkflowInfo } from "../../lib/api"
import { outputsOf } from "../../../nodes/outputs"
import { attachmentKey, TRIGGER_TYPE } from "../../lib/graph-edit"
import { edgeKey, layoutGraph } from "../../lib/layout"
import { inFlight, latestByNode, nodeState, runCounts, wasTaken } from "../../lib/run-status"
import { FLOW_CSS, FlowEdge } from "./flow-edge"
import { CardNode, NodeCard, describeNode, describeTrigger, kindColor } from "./node-card"
import { NoteCard, type NoteNode } from "./note-card"
import { CommandPalette, placePalette, type PaletteItem } from "./palette"

const nodeTypes = { automation: NodeCard, note: NoteCard }
const edgeTypes = { flow: FlowEdge }

export const PALETTE_MIME = "application/x-automation-node"

export type Positions = Record<string, { x: number; y: number }>

/** What the editor can do on the canvas. Leave out to show the graph read-only. */
export type EditHandlers = {
  onMove: (id: string, position: { x: number; y: number }) => void
  onConnect: (connection: { source: string; target: string; output: string }) => void
  onAttach: (connection: AutomationAttachment) => void
  onDeleteNodes: (ids: string[]) => void
  onDeleteConnections: (keys: string[]) => void
  /**
   * A node was chosen in the palette (or dropped); the position is in canvas coordinates.
   * With `from`, it is also connected after that node's output.
   */
  onDrop: (item: { type: string; label: string }, position: { x: number; y: number }, from?: { source: string; output: string }) => void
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
  /** Run id, used to load the current durable loop iteration. */
  runId?: string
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
  runId,
  waitingUntil,
}: Props) {
  const { graph } = automation
  const flow = useReactFlow()
  const chosen = useMemo(() => new Set(selectedIds), [selectedIds])
  const paneWidth = useStore((s) => s.width)
  const paneHeight = useStore((s) => s.height)

  // The command palette for adding nodes: opened by the Add node button, Tab or /, or by
  // dropping a connection on empty canvas. `left`/`top` are pixels in the canvas, `at` the
  // canvas point the node goes to, and `from` the output it is connected after.
  const wrapper = useRef<HTMLDivElement>(null)
  const pointer = useRef<{ x: number; y: number } | null>(null)
  const [palette, setPalette] = useState<{
    left: number; top: number; at: { x: number; y: number }; from?: { source: string; output: string }; context?: string
  } | null>(null)
  const openPalette = useCallback((client?: { x: number; y: number } | null, from?: { source: string; output: string }, context?: string) => {
    const rect = wrapper.current?.getBoundingClientRect()
    if (!rect) return
    const point = client ?? { x: rect.left + rect.width / 2, y: rect.top + rect.height / 3 }
    const at = flow.screenToFlowPosition(point)
    setPalette({
      ...placePalette(point.x - rect.left, point.y - rect.top, rect.width, rect.height),
      // after an output the node's left edge goes where the wire was let go; otherwise its middle
      at: from ? { x: at.x, y: at.y - 40 } : { x: at.x - 120, y: at.y - 40 },
      from,
      context,
    })
  }, [flow])
  const closePalette = useCallback(() => setPalette(null), [])
  useEffect(() => {
    if (!edit) {
      setPalette(null)
      return
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return
      if (event.key !== "Tab" && event.key !== "/") return
      if (event.key === "Tab" && event.shiftKey) return
      const target = event.target as HTMLElement | null
      if (target?.closest("input, textarea, select, [contenteditable=''], [contenteditable='true'], [role='dialog']")) return
      // Tab keeps moving focus through the page unless the canvas (or nothing) has it
      const focus = document.activeElement
      if (event.key === "Tab" && focus && focus !== document.body && !wrapper.current?.contains(focus)) return
      event.preventDefault()
      openPalette(pointer.current)
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [edit, openPalette])
  const pickFromPalette = (item: PaletteItem) => {
    if (palette) edit?.onDrop(item, palette.at, palette.from)
    setPalette(null)
  }
  const onConnectEnd = useCallback((event: MouseEvent | TouchEvent, state: FinalConnectionState) => {
    // only a wire from an output that was let go on empty canvas
    if (state.isValid || state.fromHandle?.type !== "source" || !state.fromNode) return
    if (state.fromHandle.id === "attachment") return
    const target = event.target as Element | null
    if (!target?.closest(".react-flow__pane")) return
    const point = "changedTouches" in event ? event.changedTouches[0] : event
    const output = state.fromHandle.id ?? "main"
    const name = graph.nodes.find((n) => n.id === state.fromNode!.id)?.name ?? state.fromNode.id
    openPalette({ x: point.clientX, y: point.clientY }, { source: state.fromNode.id, output }, output === "main" ? `Add after "${name}"` : `Add after "${output}"`)
  }, [graph, openPalette])
  const paletteNodes = useMemo(() => [...nodeInfo.values()], [nodeInfo])
  const paletteWorkflows = useMemo(() => [...workflowInfo.values()], [workflowInfo])
  const loopRun = useMemo(
    () => [...(nodeRuns ?? [])].reverse().find((item) => item.node_type === "loop" && item.loop),
    [nodeRuns]
  )
  const loopIsActive = Boolean(loopRun?.status === "waiting" && (runStatus === "running" || runStatus === "waiting"))
  const loopIterations = useLoopIterations(
    automation.id,
    runId ?? "",
    loopRun?.loop?.id ?? "",
    Boolean(runId && loopRun?.loop),
    loopIsActive
  )
  const selectedIteration = useMemo(() => {
    const iterations = loopIterations.data?.iterations ?? []
    return iterations.find((item) => item.status === "running" || item.status === "waiting") ?? iterations.at(-1)
  }, [loopIterations.data])
  const loopBodyIds = useMemo(() => {
    if (!loopRun) return new Set<string>()
    const queue = graph.connections
      .filter((connection) => connection.source === loopRun.node_id && (connection.output ?? "main") === "loop")
      .map((connection) => connection.target)
    const visited = new Set<string>()
    while (queue.length) {
      const id = queue.shift()!
      if (visited.has(id)) continue
      visited.add(id)
      if (graph.nodes.find((node) => node.id === id)?.type === "loop_end") continue
      for (const connection of graph.connections) {
        if (connection.source === id) queue.push(connection.target)
      }
    }
    return visited
  }, [graph, loopRun])
  const childSteps = (selectedIteration?.node_runs?.items ?? []).filter((item) => loopBodyIds.has(item.node_id))
  const childStepIds = useMemo(() => new Set(childSteps.map((item) => item.node_id)), [childSteps])
  const displayRuns = useMemo(() => {
    if (!childSteps.length) return nodeRuns
    return [...(nodeRuns ?? []).filter((item) => !loopBodyIds.has(item.node_id)), ...childSteps]
  }, [nodeRuns, loopBodyIds, childSteps])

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
  const latest = useMemo(() => (displayRuns ? latestByNode(displayRuns) : undefined), [displayRuns])
  const counts = useMemo(() => (displayRuns ? runCounts(displayRuns) : undefined), [displayRuns])
  const completedSteps = childSteps.filter((item) => item.status === "success").length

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
            attachmentKind: info?.attachment_kind,
            attachmentPorts: info?.attachment_ports,
            outputs: outputsOf({ outputs: info?.outputs, outputsFrom: info?.outputs_from }, node.parameters, node.on_error),
            state: loopIsActive && loopBodyIds.has(node.id) && !childStepIds.has(node.id)
              ? "idle"
              : nodeState(node.id, latest),
            loopProgress: node.id === loopRun?.node_id && loopRun.loop
              ? `Iteration ${(selectedIteration?.iteration ?? 0) + 1}/${loopRun.loop.total} · ${completedSteps}/${loopBodyIds.size} steps`
              : undefined,
            unreachable: !edit && layout.unreachable.has(node.id),
            canRollback: Boolean(workflow?.can_rollback),
            runs: counts?.get(node.id) ?? 0,
            durable: automation.execution_mode === "durable",
            selected: chosen.has(node.id),
            errors: errors?.get(node.id),
            editable: Boolean(edit),
            waitingUntil: runStatus === "waiting" ? waitingUntil : null,
            progress: runStatus === "waiting" && latest?.get(node.id)?.status === "waiting" ? latest.get(node.id)?.progress : undefined,
            pulsing: live?.nodes.has(node.id) || (nodeState(node.id, latest) === "waiting" && (runStatus === "running" || runStatus === "waiting")),
          },
        }
      }),
    ],
    [graph, layout, positions, latest, counts, nodeInfo, workflowInfo, chosen, noteNodes, errors, edit, automation.execution_mode, live, flow, runStatus, waitingUntil, loopRun, selectedIteration, completedSteps, loopBodyIds]
  )

  const edges = useMemo<Edge[]>(
    () => [
      ...(graph.attachments ?? []).map(({ source, target, port }): Edge => ({
        id: attachmentKey({ source, target, port }),
        source, target, sourceHandle: "attachment", targetHandle: `attachment:${port}`,
        type: "smoothstep", deletable: Boolean(edit), selected: Boolean(edit) && selectedEdge === attachmentKey({ source, target, port }),
        style: { strokeDasharray: "4 4", strokeWidth: 2, stroke: "var(--fg-muted, #a1a1aa)" },
      })),
      ...graph.connections.map((connection) => {
        const output = connection.output ?? "main"
        const loopEntryTaken = connection.source === loopRun?.node_id && output === "loop" && childStepIds.has(connection.target)
        const taken = loopEntryTaken || wasTaken(connection, latest)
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
    ],
    [graph, layout, latest, edit, live, selectedEdge, loopRun, childStepIds]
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
        if (connection.sourceHandle === "attachment" && connection.targetHandle?.startsWith("attachment:")) {
          edit?.onAttach({ source: connection.source, target: connection.target, port: connection.targetHandle.slice("attachment:".length) })
          return
        }
        if (connection.sourceHandle === "attachment" || connection.targetHandle?.startsWith("attachment:")) return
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
      ref={wrapper}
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
      onConnectEnd={edit ? onConnectEnd : undefined}
      onPaneMouseMove={(event) => { pointer.current = { x: event.clientX, y: event.clientY } }}
      onPaneMouseLeave={() => { pointer.current = null }}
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
      onPaneClick={() => { setSelectedEdge(null); onSelectIds([]); setPalette(null) }}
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
          <Button size="small" variant="secondary" title="Add a node (Tab or /)" onClick={() => openPalette(null)}>
            + Add node <kbd style={{ marginLeft: 4, fontFamily: "inherit", fontSize: 10.5, color: "var(--fg-muted, #a1a1aa)" }}>Tab</kbd>
          </Button>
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
      {edit && palette && (
        <CommandPalette
          nodeTypes={paletteNodes}
          workflows={paletteWorkflows}
          mode={automation.execution_mode}
          at={{ left: palette.left, top: palette.top }}
          context={palette.context}
          onPick={pickFromPalette}
          onClose={closePalette}
        />
      )}
    </ReactFlow>
  )
}
