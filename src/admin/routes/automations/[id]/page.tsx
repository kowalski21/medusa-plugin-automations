import { ChevronLeft } from "@medusajs/icons"
import { Badge, Button, Container, Heading, Select, StatusBadge, Text, toast, usePrompt } from "@medusajs/ui"
import { useQueryClient } from "@tanstack/react-query"
import { withAutomationQueryClient } from "../../../components/query-provider"
import { ReactFlowProvider } from "@xyflow/react"
import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { Link, useBlocker, useNavigate, useParams, useSearchParams } from "react-router-dom"
import { sdk } from "../../../lib/sdk"
import { AutomationCanvas, type EditHandlers, type Positions } from "../../../components/flow/canvas"
import { NodeDetail, RunSummary } from "../../../components/flow/detail-panel"
import { ErrorAlert } from "../../../components/flow/error-alert"
import { NodeEditor } from "../../../components/flow/node-editor"
import { RunLog } from "../../../components/flow/run-log"
import { TestRunPanel } from "../../../components/flow/test-panel"
import { Palette, type PaletteItem } from "../../../components/flow/palette"
import { TriggerSettings } from "../../../components/trigger-settings"
import { sameTriggers, TriggersEditor, triggersForSave, triggersProblem } from "../../../components/triggers-editor"
import { triggersOf, type TriggerConfig } from "../../../../triggers"
import { VersionPanel } from "../../../components/flow/version-panel"
import {
  savedLayout,
  triggerSample,
  useAutomation,
  useAutomationRuns,
  useAutomationVersion,
  useAutomationVersions,
  useAutomationRun,
  useRestoreVersion,
  useNodeTypes,
  useCancelRun,
  useRetryRun,
  useSaveAutomation,
  useWorkflowCatalog,
  type Automation,
} from "../../../lib/api"
import {
  addConnection,
  addNode,
  connectionProblem,
  removeConnections,
  removeNodes,
  sameGraph,
  splitProblems,
  updateNode,
  type GraphProblems,
} from "../../../lib/graph-edit"
import { liftInventorySyncAttachments } from "../../../lib/inventory-sync-graph"
import { NODE_WIDTH, X_GAP, layoutGraph } from "../../../lib/layout"
import type { AutomationGraph } from "../../../../types"
import { latestByNode, nodeState } from "../../../lib/run-status"
import { copySelection, parseClipboard, pasteInto, type ClipboardPayload } from "../../../lib/clipboard"
import { downloadJson } from "../../../lib/download"
import { EditHistory } from "../../../lib/edit-history"
import { fileNameFor, toCreateBody, toFile } from "../../../lib/automation-file"
import { isNoteId, newNote, savedNotes, type Note } from "../../../lib/notes"

type Snapshot = { graph: AutomationGraph; positions: Positions; notes: Note[] }
const PASTE_STEP = 48

const NO_RUN = "none"

/** True when the key or clipboard event belongs to a text field, which keeps its own undo and copy. */
const isTyping = (target: EventTarget | null) =>
  target instanceof HTMLElement &&
  (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName) || Boolean(target.closest(".cm-editor")))

const runColor = (status: string) =>
  status === "success" ? "green" : status === "failed" ? "red" : status === "canceled" ? "grey" : "orange"

function draftFor(automation: Automation): { graph: AutomationGraph; positions: Positions; notes: Note[] } {
  const graph = liftInventorySyncAttachments(structuredClone(automation.graph))
  const known = new Set(graph.nodes.map((node) => node.id))
  const saved = savedLayout(automation)
  const automatic = layoutGraph(graph).positions
  const positions: Positions = { ...automatic }

  for (const [nodeId, position] of Object.entries(saved)) {
    if (known.has(nodeId)) positions[nodeId] = position
  }

  for (const { source, target } of graph.attachments ?? []) {
    if (saved[source] || !positions[target] || !automatic[target] || !automatic[source]) continue
    positions[source] = {
      x: positions[target].x + automatic[source].x - automatic[target].x,
      y: positions[target].y + automatic[source].y - automatic[target].y,
    }
  }

  return { graph, positions, notes: savedNotes(automation) }
}

const AutomationPage = () => {
  const { id = "" } = useParams()
  const [searchParams] = useSearchParams()
  const automation = useAutomation(id)
  const runs = useAutomationRuns(id)
  const nodeTypes = useNodeTypes()
  const workflows = useWorkflowCatalog()

  const save = useSaveAutomation(id)

  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const prompt = usePrompt()
  const [deleting, setDeleting] = useState(false)
  const [duplicating, setDuplicating] = useState(false)
  const duplicateAutomation = async (source: NonNullable<typeof automation.data>["automation"]) => {
    setDuplicating(true)
    try {
      const file = toFile(source, savedLayout(source), savedNotes(source))
      const created = await sdk.client.fetch<{ automation: { id: string } }>("/admin/automations", {
        method: "POST",
        body: { ...toCreateBody(file, `${source.name} (copy)`), error_automation_id: source.error_automation_id ?? undefined },
      })
      queryClient.invalidateQueries({ queryKey: ["automations"] })
      toast.success("Duplicated. The copy is inactive")
      navigate(`/automations/${created.automation.id}`)
    } catch (error) {
      toast.error((error as Error).message)
    } finally {
      setDuplicating(false)
    }
  }
  const deleteAutomation = async (name: string) => {
    const confirmed = await prompt({
      title: "Delete automation",
      description: `"${name}" and its run history will be deleted. This cannot be undone.`,
      confirmText: "Delete",
      cancelText: "Cancel",
    })
    if (!confirmed) return
    setDeleting(true)
    try {
      await sdk.client.fetch(`/admin/automations/${id}`, { method: "DELETE" })
      queryClient.removeQueries({ queryKey: ["automation", id] })
      queryClient.invalidateQueries({ queryKey: ["automations"] })
      toast.success("Automation deleted")
      navigate("/automations")
    } catch (error) {
      toast.error((error as Error).message)
      setDeleting(false)
    }
  }

  // ?run=<id> (from the runs page) opens that run; ?run=active opens the newest unfinished one
  const runParam = searchParams.get("run")
  const [choice, setChoice] = useState<string | undefined>(runParam && runParam !== "active" ? runParam : undefined)
  // nodes and sticky notes can be selected together; the side panel follows a single node
  const [selectedIds, setSelectedIds] = useState<string[]>([])
  const selectedId = selectedIds.length === 1 && !isNoteId(selectedIds[0]) ? selectedIds[0] : null
  const setSelectedId = useCallback((id: string | null) => setSelectedIds(id ? [id] : []), [])
  // while editing, the changes live here until they are saved
  const [draft, setDraft] = useState<AutomationGraph | null>(null)
  const [draftPositions, setDraftPositions] = useState<Positions>({})
  const [draftNotes, setDraftNotes] = useState<Note[]>([])
  // how the automation starts, while it is being edited: saved with the graph
  const [draftTriggers, setDraftTriggers] = useState<TriggerConfig[] | null>(null)
  const [problems, setProblems] = useState<GraphProblems | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [switching, setSwitching] = useState(false)
  // what the side panel shows when no node is selected
  const [panel, setPanel] = useState<"test" | "history" | null>(null)
  // a version chosen in the history; otherwise the run's own version, else the current one
  const [viewVersion, setViewVersion] = useState<number | null>(null)
  const restore = useRestoreVersion(id)
  const [draftAutomationId, setDraftAutomationId] = useState<string | null>(null)
  const savedAutomation = automation.data?.automation
  const currentVersion = savedAutomation?.version
  const viewingPastVersion = viewVersion !== null && currentVersion !== undefined && viewVersion !== currentVersion
  const editing = draft !== null && draftAutomationId === savedAutomation?.id && !viewingPastVersion
  // nodes moved since editing began count as unsaved too
  const [moved, setMoved] = useState(false)
  const triggersChanged = draftTriggers !== null && savedAutomation !== undefined && !sameTriggers(draftTriggers, triggersOf(savedAutomation))
  const unsaved =
    draft !== null && draftAutomationId === savedAutomation?.id &&
    (moved || triggersChanged || !sameGraph(draft, savedAutomation?.graph ?? draft))

  useEffect(() => {
    if (unsaved) setPanel(null)
  }, [unsaved])

  // leaving the page, or closing the tab, with unsaved edits asks first
  const blocker = useBlocker(
    ({ currentLocation, nextLocation }) => unsaved && currentLocation.pathname !== nextLocation.pathname
  )
  useEffect(() => {
    if (blocker.state === "blocked") {
      if (window.confirm("You have unsaved changes to this automation. Leave without saving?")) {
        blocker.proceed()
      } else {
        blocker.reset()
      }
    }
  }, [blocker])
  useEffect(() => {
    if (!unsaved) return
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault()
      event.returnValue = ""
    }
    window.addEventListener("beforeunload", warn)
    return () => window.removeEventListener("beforeunload", warn)
  }, [unsaved])

  // undo and redo: each step is a snapshot of the graph, the positions and the notes
  const [history] = useState(() => new EditHistory<Snapshot>())
  const [, bumpHistory] = useState(0)
  const live = useRef<Snapshot | null>(null)
  live.current = draft ? { graph: draft, positions: draftPositions, notes: draftNotes } : null
  const selectedRef = useRef<string[]>([])
  selectedRef.current = selectedIds
  const pastes = useRef(0)

  const resetDraft = useCallback((source: Automation) => {
    const next = draftFor(source)
    setDraft(next.graph)
    setDraftAutomationId(source.id)
    setDraftTriggers(triggersOf(source))
    setDraftPositions(next.positions)
    setDraftNotes(next.notes)
    setMoved(false)
    setProblems(null)
    setNotice(null)
    setSelectedId(null)
    history.clear()
    pastes.current = 0
    bumpHistory((n) => n + 1)
  }, [history, setSelectedId])

  // Open the current graph in the editor immediately; edits stay in a local draft until saved.
  useEffect(() => {
    if (savedAutomation && draftAutomationId !== savedAutomation.id) {
      resetDraft(savedAutomation)
    }
  }, [savedAutomation, draftAutomationId, resetDraft])

  const checkpoint = useCallback(
    (key?: string) => {
      if (live.current) {
        history.checkpoint(live.current, key)
        bumpHistory((n) => n + 1)
      }
    },
    [history]
  )
  const applySnapshot = useCallback((snapshot: Snapshot) => {
    setDraft(snapshot.graph)
    setDraftPositions(snapshot.positions)
    setDraftNotes(snapshot.notes)
    setMoved(true)
    const there = new Set([...snapshot.graph.nodes.map((n) => n.id), ...snapshot.notes.map((n) => n.id)])
    setSelectedIds((ids) => ids.filter((id) => there.has(id)))
    bumpHistory((n) => n + 1)
  }, [])
  const undo = useCallback(() => {
    const previous = live.current && history.undo(live.current)
    if (previous) applySnapshot(previous)
  }, [history, applySnapshot])
  const redo = useCallback(() => {
    const next = live.current && history.redo(live.current)
    if (next) applySnapshot(next)
  }, [history, applySnapshot])

  const pasteFrom = useCallback(
    (payload: ClipboardPayload, offset: number) => {
      if (!live.current) return
      checkpoint()
      const result = pasteInto(live.current.graph, live.current.positions, live.current.notes, payload, { x: offset, y: offset })
      setDraft(result.graph)
      setDraftPositions(result.positions)
      setDraftNotes(result.notes)
      setSelectedIds(result.pasted)
      setMoved(true)
    },
    [checkpoint]
  )
  const deleteSelection = useCallback(
    (ids: string[]) => {
      checkpoint("delete")
      setDraft((prev) => (prev ? removeNodes(prev, ids.filter((id) => !isNoteId(id))) : prev))
      setDraftNotes((prev) => prev.filter((n) => !ids.includes(n.id)))
      setSelectedIds((current) => current.filter((id) => !ids.includes(id)))
      setMoved(true)
    },
    [checkpoint]
  )

  // keyboard: undo, redo, duplicate, select all; copy, cut and paste go through the clipboard events
  const keys = useRef<Record<string, (event: any) => void>>({})
  keys.current = {
    keydown: (event: KeyboardEvent) => {
      if (isTyping(event.target) || !(event.metaKey || event.ctrlKey)) return
      const key = event.key.toLowerCase()
      if (key === "z") {
        event.preventDefault()
        event.shiftKey ? redo() : undo()
      } else if (key === "y") {
        event.preventDefault()
        redo()
      } else if (key === "d" && live.current) {
        const payload = copySelection(live.current.graph, live.current.positions, live.current.notes, selectedRef.current)
        if (payload) {
          event.preventDefault()
          pasteFrom(payload, PASTE_STEP)
        }
      } else if (key === "a" && live.current) {
        event.preventDefault()
        setSelectedIds([...live.current.graph.nodes.map((n) => n.id), ...live.current.notes.map((n) => n.id)])
      }
    },
    copy: (event: ClipboardEvent) => copyOrCut(event, false),
    cut: (event: ClipboardEvent) => copyOrCut(event, true),
    paste: (event: ClipboardEvent) => {
      if (isTyping(event.target)) return
      const payload = parseClipboard(event.clipboardData?.getData("text/plain") ?? "")
      if (!payload) return
      event.preventDefault()
      pastes.current += 1
      pasteFrom(payload, PASTE_STEP * pastes.current)
    },
  }
  const copyOrCut = (event: ClipboardEvent, cut: boolean) => {
    if (isTyping(event.target) || !live.current || window.getSelection()?.toString()) return
    const payload = copySelection(live.current.graph, live.current.positions, live.current.notes, selectedRef.current)
    if (!payload) return
    event.clipboardData?.setData("text/plain", JSON.stringify(payload))
    event.preventDefault()
    pastes.current = 0
    if (cut) deleteSelection(selectedRef.current)
  }
  useEffect(() => {
    if (!editing) return
    const names = ["keydown", "copy", "cut", "paste"] as const
    const listeners = names.map((name) => [name, (event: Event) => keys.current[name](event)] as const)
    for (const [name, listener] of listeners) document.addEventListener(name, listener)
    return () => {
      for (const [name, listener] of listeners) document.removeEventListener(name, listener)
    }
  }, [editing])

  const handlers = useMemo<EditHandlers>(
    () => ({
      onMove: (nodeId, position) => {
        setMoved(true)
        if (isNoteId(nodeId)) {
          setDraftNotes((prev) => prev.map((n) => (n.id === nodeId ? { ...n, x: position.x, y: position.y } : n)))
        } else {
          setDraftPositions((prev) => ({ ...prev, [nodeId]: position }))
        }
      },
      onDragStart: () => checkpoint(),
      onAddNote: (position) => {
        checkpoint()
        const note = newNote(position)
        setDraftNotes((prev) => [...prev, note])
        setSelectedIds([note.id])
        setMoved(true)
      },
      onNoteChange: (id, patch) => {
        checkpoint(`note:${id}:${Object.keys(patch).join(",")}`)
        setMoved(true)
        setDraftNotes((prev) => prev.map((n) => (n.id === id ? { ...n, ...patch } : n)))
      },
      onUndo: undo,
      onRedo: redo,
      canUndo: history.canUndo,
      canRedo: history.canRedo,
      onConnect: (connection) =>
        setDraft((prev) => {
          if (!prev) return prev
          const problem = connectionProblem(prev, connection)
          if (problem) {
            setNotice(problem)
            return prev
          }
          setNotice(null)
          checkpoint()
          return addConnection(prev, connection)
        }),
      onAttach: (wire) => {
        const graph = live.current?.graph
        if (!graph) return
        const child = graph.nodes.find(({ id }) => id === wire.source)
        const root = graph.nodes.find(({ id }) => id === wire.target)
        const types = nodeTypes.data?.node_types ?? []
        const kinds = [types.find(({ type }) => type === child?.type)?.attachment_kind ?? []].flat()
        const port = types.find(({ type }) => type === root?.type)?.attachment_ports?.find(({ id }) => id === wire.port)
        const bindings = graph.attachments ?? []
        if (!port || !kinds.includes(port.kind) || wire.source === wire.target || bindings.some(({ source }) => source === wire.source)) {
          setNotice("Choose a compatible port for this sub-node")
          return
        }
        if (port.max !== undefined && bindings.filter(({ target, port }) => target === wire.target && port === wire.port).length >= port.max) {
          setNotice("This attachment port is full")
          return
        }
        const parents = new Map(bindings.map(({ source, target }) => [source, target]))
        for (let rootId: string | undefined = wire.target; rootId; rootId = parents.get(rootId)) {
          if (rootId === wire.source) {
            setNotice("Attachments cannot form a cycle")
            return
          }
        }
        checkpoint()
        setNotice(null)
        setDraft({ ...graph, attachments: [...bindings, wire] })
      },
      onDeleteNodes: deleteSelection,
      onDeleteConnections: (keys) => {
        checkpoint("delete")
        setDraft((prev) => (prev ? removeConnections(prev, keys) : prev))
      },
      onDrop: (item, position) => {
        checkpoint()
        setDraft((prev) => {
          if (!prev) return prev
          const added = addNode(prev, item)
          setDraftPositions((p) => ({ ...p, [added.node.id]: position }))
          setSelectedId(added.node.id)
          return added.graph
        })
      },
    }),
    [checkpoint, deleteSelection, undo, redo, history.canUndo, history.canRedo, nodeTypes.data]
  )

  // a run chosen from the runs page may be older than the ones listed here
  const asked = useAutomationRun(id, choice && choice !== NO_RUN && !(runs.data?.runs ?? []).some((r) => r.id === choice) ? choice : undefined)
  const runList = asked.data && !(runs.data?.runs ?? []).some((r) => r.id === asked.data.run.id) ? [asked.data.run, ...(runs.data?.runs ?? [])] : runs.data?.runs ?? []
  // the newest run is shown until one is chosen
  // from the list's "in progress" badge (?run=active): the newest run that has not finished
  const wantsActive = searchParams.get("run") === "active"
  const unfinished = runList.find((r) => r.status === "running" || r.status === "waiting")
  const defaultRun = wantsActive ? unfinished : runList[0]
  // A historical run should not hide a newer saved graph on initial page load.
  // The user can still select that run explicitly to inspect its version.
  const defaultToCurrentGraph =
    !choice &&
    !wantsActive &&
    currentVersion != null &&
    defaultRun?.version != null &&
    defaultRun.version !== currentVersion
  const run =
    choice === NO_RUN || defaultToCurrentGraph
      ? undefined
      : runList.find((r) => r.id === choice) ??
        (choice ? undefined : defaultRun)

  useEffect(() => {
    if (unsaved || viewVersion !== null || !choice || run?.version == null || run.version === currentVersion) return
    setViewVersion(run.version)
  }, [choice, run?.id, run?.version, currentVersion, unsaved, viewVersion])

  // Retry: continues a failed simple-mode run from the node that failed. Durable runs are rolled
  // back when they fail, so there is nothing to continue from.
  const retry = useRetryRun(id)
  const stop = useCancelRun()
  const confirm = usePrompt()
  const canStop = run?.status === "running" || run?.status === "waiting"
  const runItems = run?.node_runs?.items ?? []
  const canRetry =
    run?.status === "failed" &&
    run.execution_mode === "simple" &&
    automation.data?.automation.execution_mode === "simple" &&
    runItems[runItems.length - 1]?.status === "failed"

  // Replay: walks the run's nodes one by one so the path and the pulse can be watched,
  // since a run that finishes in milliseconds is over before anything can be seen.
  const [play, setPlay] = useState<string | null>(null)
  const [step, setStep] = useState(0)
  const total = run?.node_runs?.items?.length ?? 0
  const playing = play !== null && run?.id === play && total > 0
  useEffect(() => {
    if (!playing) return
    setStep(0)
    const timer = setInterval(() => setStep((current) => current + 1), 800)
    return () => clearInterval(timer)
  }, [playing, play, total])
  useEffect(() => {
    if (playing && step >= total) setPlay(null)
  }, [playing, step, total])

  const wantedVersion = viewingPastVersion ? viewVersion : undefined
  const oldVersion = useAutomationVersion(id, wantedVersion !== currentVersion ? wantedVersion : undefined)
  const versions = useAutomationVersions(id, panel === "history")

  const nodeInfo = useMemo(
    () => new Map((nodeTypes.data?.node_types ?? []).map((n) => [n.type, n])),
    [nodeTypes.data]
  )
  const workflowInfo = useMemo(
    () => new Map((workflows.data?.workflows ?? []).map((w) => [w.node_type, w])),
    [workflows.data]
  )
  const latest = useMemo(
    () => (run ? latestByNode(run.node_runs?.items ?? []) : undefined),
    [run]
  )

  // the node types say which outputs a node has; drawing before they are known
  // would leave connections without a handle to attach to
  if (automation.isLoading || nodeTypes.isLoading || !draft || draftAutomationId !== id) {
    return <Container><Text className="text-ui-fg-subtle">Loading…</Text></Container>
  }
  if (automation.isError || !automation.data) {
    return (
      <Container>
        <ErrorAlert>
          {(automation.error as Error | null)?.message ?? "Automation not found"}
        </ErrorAlert>
      </Container>
    )
  }

  const { automation: a } = automation.data
  // the graph of an older version is drawn once it has loaded
  const versionGraph = wantedVersion !== undefined && wantedVersion !== a.version ? oldVersion.data?.version.graph : undefined
  const drawnVersion = versionGraph ? wantedVersion! : a.version
  // a run is only drawn over the graph it ran on
  const overlayRun = run && (run.version == null || run.version === drawnVersion) ? run : undefined
  const replaying = playing && step < total && overlayRun?.id === run?.id
  const overlayItems = overlayRun?.node_runs?.items ?? []
  const shownItems = replaying ? overlayItems.slice(0, step) : overlayItems

  const changed = Boolean(draft) && !sameGraph(draft!, a.graph)
  const discardChanges = () => {
    if (unsaved && !window.confirm("Discard your changes?")) return
    setViewVersion(null)
    setPanel(null)
    resetDraft(a)
  }

  // Only the mode changes; edits being made in the editor stay as they are.
  const switchMode = async (mode: "simple" | "durable") => {
    setSwitching(true)
    try {
      await sdk.client.fetch(`/admin/automations/${a.id}`, { method: "POST", body: { execution_mode: mode } })
      await queryClient.invalidateQueries({ queryKey: ["automation", a.id] })
      await queryClient.invalidateQueries({ queryKey: ["automation-versions", a.id] })
      setProblems(null)
      toast.success(`Switched to ${mode}`)
    } catch (error) {
      toast.error((error as Error).message)
    } finally {
      setSwitching(false)
    }
  }

  const onSave = () => {
    if (!draft) return
    const missing = triggersChanged && draftTriggers ? triggersProblem(draftTriggers) : null
    if (missing) {
      setSelectedId(draft.nodes.find((n) => n.type === "trigger")?.id ?? null)
      setNotice(`The trigger is not finished. ${missing}`)
      return
    }
    setNotice(null)
    const layout: Positions = {}
    for (const node of draft.nodes) {
      const position = draftPositions[node.id]
      if (position) layout[node.id] = { x: Math.round(position.x), y: Math.round(position.y) }
    }
    save.mutate(
      { graph: changed ? draft : undefined, triggers: triggersChanged && draftTriggers ? triggersForSave(draftTriggers) : undefined, layout, metadata: { ...(a.metadata ?? {}), notes: draftNotes.map((n) => ({ ...n, x: Math.round(n.x), y: Math.round(n.y) })) } },
      {
        onSuccess: ({ automation: saved }) => {
          // A selected run may belong to the version before this save. Leave historical
          // run/version views and show the graph that was just saved.
          setChoice(NO_RUN)
          setViewVersion(null)
          setPlay(null)
          resetDraft(saved)
        },
        onError: (error) => setProblems(splitProblems((error as Error).message, draft)),
      }
    )
  }

  const addFromPalette = (item: PaletteItem) => {
    if (!draft) return
    // new nodes go to the right of everything already placed
    const xs = draft.nodes.map((n) => draftPositions[n.id]?.x ?? 0)
    const anchor = selectedId ? draftPositions[selectedId] : undefined
    checkpoint()
    const added = addNode(draft, item)
    setDraft(added.graph)
    setDraftPositions((prev) => ({
      ...prev,
      [added.node.id]: { x: Math.max(0, ...xs) + NODE_WIDTH + X_GAP, y: anchor?.y ?? 0 },
    }))
    setSelectedId(added.node.id)
  }

  const shown = editing ? { ...a, graph: draft! } : versionGraph ? { ...a, graph: versionGraph } : a
  const selectedNode = editing ? draft?.nodes.find((n) => n.id === selectedId) : undefined
  const showRunOverlay = !unsaved && Boolean(overlayRun)
  // a captured webhook payload stands in for a run until there is one: real values in the suggestions
  const sample = triggerSample(a)
  const sampleRun = sample ? { trigger: { type: a.trigger_type, data: sample.data }, node_runs: { items: [] } } : undefined

  return (
    <Container className="divide-y p-0">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 px-6 py-4">
        <Link to="/automations" className="text-ui-fg-subtle" aria-label="Back to automations" style={{ display: "flex" }}>
          <ChevronLeft />
        </Link>
        <Heading>{a.name}</Heading>
        <StatusBadge color={a.is_active ? "green" : "grey"}>{a.is_active ? "Active" : "Inactive"}</StatusBadge>
        <Badge size="2xsmall">{a.execution_mode} · v{a.version}</Badge>

        {editing && (
          <div style={{ marginLeft: "auto", display: "flex", alignItems: "center", gap: 8 }}>
            <Text size="small" className="text-ui-fg-subtle">{unsaved ? "Unsaved changes" : "No changes"}</Text>
            <Button size="small" variant="secondary" onClick={() => { checkpoint(); setMoved(true); setDraftPositions(layoutGraph(draft!).positions) }}>
              Auto layout
            </Button>
            <Button size="small" variant="secondary" onClick={discardChanges} disabled={!unsaved || save.isPending}>Discard</Button>
            <Button size="small" onClick={onSave} isLoading={save.isPending} disabled={!unsaved}>Save</Button>
          </div>
        )}
          <div style={{ marginLeft: "auto", display: "flex", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
            {viewingPastVersion && (
              <Button size="small" variant="secondary" onClick={() => { setViewVersion(null); setChoice(NO_RUN) }}>Back to current</Button>
            )}
            <div style={{ width: 300 }}>
              <Select
            disabled={unsaved}
            size="small"
            value={run?.id ?? NO_RUN}
            onValueChange={(value) => {
              setChoice(value)
              const selectedRun = runList.find((item) => item.id === value)
              setViewVersion(selectedRun?.version != null && selectedRun.version !== currentVersion ? selectedRun.version : null)
              setSelectedId(null)
            }}
          >
            <Select.Trigger>
              <Select.Value placeholder="Show a run" />
            </Select.Trigger>
            <Select.Content>
              <Select.Item value={NO_RUN}>Graph only</Select.Item>
              {runList.map((r) => (
                <Select.Item key={r.id} value={r.id}>
                  {new Date(r.created_at).toLocaleString()} · {r.status}
                </Select.Item>
              ))}
            </Select.Content>
              </Select>
            </div>
            {canStop && (
              <Button
                size="small"
                variant="danger"
                isLoading={stop.isPending}
                onClick={async () => {
                  const ok = await confirm({
                    title: "Stop this run?",
                    description: "It stops where it is. What its nodes already did is not undone.",
                    confirmText: "Stop run",
                    cancelText: "Keep running",
                  })
                  if (ok)
                    stop.mutate(
                      { automationId: id, runId: run!.id },
                      { onSuccess: () => toast.success("Run stopped"), onError: (error) => toast.error((error as Error).message) }
                    )
                }}
              >
                Stop run
              </Button>
            )}
            {canRetry && (
              <Button
                size="small"
                variant="secondary"
                isLoading={retry.isPending}
                onClick={() =>
                  retry.mutate(run!.id, {
                    onSuccess: ({ run: next }) => {
                      setChoice(next.id)
                      setSelectedId(null)
                      next.status === "success" ? toast.success("Retry succeeded") : toast.error(next.error ?? "The retry failed too")
                    },
                    onError: (error) => toast.error((error as Error).message),
                  })
                }
              >
                Retry from failed node
              </Button>
            )}
            {overlayRun && overlayItems.length > 0 && (
              <Button size="small" variant="secondary" disabled={replaying} onClick={() => { setSelectedId(null); setPlay(overlayRun.id) }}>
                Replay
              </Button>
            )}
            <Button size="small" variant={panel === "test" ? "primary" : "secondary"} disabled={unsaved} title={unsaved ? "Save or discard changes before testing." : undefined} onClick={() => { setPanel((p) => (p === "test" ? null : "test")); setSelectedId(null) }}>
              Test run
            </Button>
            <Button size="small" variant={panel === "history" ? "primary" : "secondary"} disabled={unsaved} title={unsaved ? "Save or discard changes before viewing history." : undefined} onClick={() => { setPanel((p) => (p === "history" ? null : "history")); setSelectedId(null) }}>
              History
            </Button>
            <Link to={`/automations/runs?automation=${id}`}>
              <Button size="small" variant="secondary">All runs</Button>
            </Link>
            <TriggerSettings
              automation={a}
              disabled={unsaved}
              onSaved={(saved) => setDraftTriggers(triggersOf(saved))}
            />
            <Button size="small" variant="secondary" isLoading={duplicating} disabled={unsaved} onClick={() => duplicateAutomation(a)}>Duplicate</Button>
            <Button size="small" variant="secondary" onClick={() => downloadJson(fileNameFor(a.name), toFile(a, savedLayout(a), savedNotes(a)))}>Export</Button>
            <Button size="small" variant="danger" isLoading={deleting} disabled={unsaved} onClick={() => deleteAutomation(a.name)}>Delete</Button>
          </div>
      </div>

      {(problems?.general.length || notice) && (
        <div className="px-6 py-2">
          <ErrorAlert>
            <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
              {notice}
              {problems?.general.map((problem) => <div key={problem}>{problem}</div>)}
            </div>
          </ErrorAlert>
        </div>
      )}

      {viewingPastVersion && wantedVersion !== undefined && wantedVersion !== a.version && (
        <div className="flex flex-wrap items-center gap-3 px-6 py-2" style={{ background: "var(--bg-subtle, #fafafa)" }}>
          {!versionGraph ? (
            <Text size="small" className="text-ui-fg-subtle">
              {oldVersion.isError ? (oldVersion.error as Error).message : `Loading version ${wantedVersion}…`}
            </Text>
          ) : viewVersion !== null ? (
            <>
              <Text size="small">
                Viewing version {drawnVersion} (the current one is {a.version}). Read-only.
              </Text>
              <Button
                size="small"
                variant="secondary"
                isLoading={restore.isPending}
                onClick={() => {
                  if (
                    window.confirm(
                      `Save version ${drawnVersion} as the new current version? Runs already started keep the version they started on.`
                    )
                  ) {
                    restore.mutate(versionGraph, {
                      onSuccess: ({ automation: saved }) => {
                        setViewVersion(null)
                        setChoice(NO_RUN)
                        resetDraft(saved)
                        toast.success(`Version ${drawnVersion} restored as a new version`)
                      },
                      onError: (error) => toast.error((error as Error).message),
                    })
                  }
                }}
              >
                Restore this version
              </Button>
              <Button size="small" variant="transparent" onClick={() => { setViewVersion(null); setChoice(NO_RUN) }}>
                Back to current
              </Button>
            </>
          ) : (
            <>
              <Text size="small" className="text-ui-fg-subtle">
                This run used version {drawnVersion}, so that version's graph is shown (the current one is {a.version}).
              </Text>
              <Button size="small" variant="transparent" onClick={() => setViewVersion(a.version)}>
                Show current version
              </Button>
            </>
          )}
        </div>
      )}

      <div style={{ display: "flex", height: "68vh", minHeight: 480 }}>
        {editing && (
          <Palette
            nodeTypes={nodeTypes.data?.node_types ?? []}
            workflows={workflows.data?.workflows ?? []}
            onAdd={addFromPalette}
          />
        )}
        <div style={{ flex: 1, minWidth: 0 }}>
          <ReactFlowProvider>
            <AutomationCanvas
              automation={shown}
              nodeRuns={showRunOverlay ? shownItems : undefined}
              nodeInfo={nodeInfo}
              workflowInfo={workflowInfo}
              selectedIds={selectedIds}
              onSelectIds={(ids) => {
                setSelectedIds(ids)
                if (ids.length > 0) setPanel(null)
              }}
              notes={editing ? draftNotes : savedNotes(a)}
              positions={editing ? draftPositions : savedLayout(a)}
              errors={problems?.byNode}
              edit={editing ? handlers : undefined}
              runStatus={showRunOverlay ? replaying ? "running" : overlayRun?.status : undefined}
              runId={showRunOverlay ? overlayRun?.id : undefined}
              waitingUntil={showRunOverlay ? overlayRun?.waiting_until : undefined}
            />
          </ReactFlowProvider>
        </div>
        <div style={{ width: 360, flex: "none", overflowY: "auto", padding: 20, borderLeft: "1px solid var(--border-base, #e4e4e7)" }}>
          {!unsaved && panel === "test" ? (
            <TestRunPanel
              automation={a}
              lastRun={runList[0]}
              sample={sample?.data}
              onStarted={(started) => {
                setChoice(started.id)
                setSelectedId(null)
                setPlay(started.id)
              }}
            />
          ) : !unsaved && panel === "history" ? (
            <VersionPanel
              versions={versions.data?.versions ?? []}
              current={a.version}
              shown={drawnVersion}
              loading={versions.isLoading}
              onShow={(version) => {
                setViewVersion(version)
                setSelectedId(null)
              }}
            />
          ) : editing ? (
            selectedNode ? (
              <NodeEditor
                key={selectedNode.id}
                node={selectedNode}
                graph={draft!}
                run={run ?? sampleRun}
                variables={a.variables}
                nodeInfo={nodeInfo}
                durable={a.execution_mode === "durable"}
                problems={problems?.byNode.get(selectedNode.id)}
                automationId={a.id}
                onSwitchDurable={() => switchMode("durable")}
                onSwitchSimple={() => switchMode("simple")}
                switching={switching}
                onChange={(patch) => {
                  checkpoint(`edit:${selectedNode.id}`)
                  setDraft((prev) => (prev ? updateNode(prev, selectedNode.id, patch) : prev))
                }}
                onAddAttachment={(port, child) => {
                  if (!draft) return
                  checkpoint()
                  const { graph, node } = addNode(draft, child)
                  const bindings = graph.attachments ?? []
                  const siblings = bindings.filter(({ target }) => target === selectedNode.id)
                  const anchor = draftPositions[selectedNode.id] ?? { x: 0, y: 0 }
                  const x = Math.max(anchor.x - 150, ...siblings.map(({ source }) => draftPositions[source]?.x ?? anchor.x))
                  setDraftPositions((current) => ({ ...current, [node.id]: { x: x + 150, y: anchor.y + 168 } }))
                  setDraft({ ...graph, attachments: [...bindings, { source: node.id, target: selectedNode.id, port }] })
                  setSelectedId(node.id)
                }}
                onDelete={() => handlers.onDeleteNodes([selectedNode.id])}
                triggerPanel={draftTriggers && (
                  <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                    <TriggersEditor automation={a} triggers={draftTriggers} onChange={setDraftTriggers} />
                    <Text size="xsmall" className="text-ui-fg-subtle">Saved with the rest of your changes. Active and Execution stay under Trigger.</Text>
                  </div>
                )}
              />
            ) : selectedIds.length > 1 ? (
              <Text size="small" className="text-ui-fg-subtle">
                {selectedIds.length} items selected. Drag to move them together, press Backspace to delete them, or
                use Ctrl/Cmd+C and Ctrl/Cmd+V to copy them here or into another automation. Ctrl/Cmd+D duplicates them.
              </Text>
            ) : selectedIds.length === 1 ? (
              <Text size="small" className="text-ui-fg-subtle">
                A sticky note. Type in it, pick a colour, drag its corners to resize it. Notes are for people:
                runs ignore them.
              </Text>
            ) : (
              <Text size="small" className="text-ui-fg-subtle">
                Select a node to edit it. Drag from a node's right dot to another node to connect them; select a
                connection or node and press Backspace to delete it, or hover a connection and press its ×.
                Hold Shift and drag to select several, Ctrl/Cmd+Z undoes, Ctrl/Cmd+C and V copy and paste.
              </Text>
            )
          ) : selectedId ? (
            <NodeDetail
              automation={shown}
              nodeId={selectedId}
              nodeRun={overlayRun ? latest?.get(selectedId) : undefined}
              state={nodeState(selectedId, overlayRun ? latest : undefined)}
              nodeInfo={nodeInfo}
              workflowInfo={workflowInfo}
              waitingUntil={overlayRun?.status === "waiting" ? overlayRun.waiting_until : null}
              runId={overlayRun?.id}
            />
          ) : (
            <RunSummary automation={shown} run={overlayRun ?? run} switching={switching} onSwitchMode={switchMode} />
          )}
        </div>
      </div>

      {run && (
        <RunLog run={run} selectedId={selectedId} onSelect={setSelectedId} />
      )}

      {runList.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 px-6 py-3">
          <Text size="xsmall" className="text-ui-fg-subtle">Recent runs</Text>
          {runList.slice(0, 8).map((r) => (
            <button
              key={r.id}
              type="button"
              onClick={() => {
                setChoice(r.id)
                setSelectedId(null)
              }}
              style={{ cursor: "pointer", background: "none", border: 0, padding: 0 }}
            >
              <StatusBadge color={runColor(r.status)}>
                {new Date(r.created_at).toLocaleTimeString()}
                {r.id === run?.id ? " ●" : ""}
              </StatusBadge>
            </button>
          ))}
        </div>
      )}
    </Container>
  )
}

export default withAutomationQueryClient(AutomationPage)
