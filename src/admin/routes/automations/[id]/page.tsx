import { ChevronLeft } from "@medusajs/icons"
import { Badge, Button, Container, Heading, Select, StatusBadge, Text, toast, usePrompt } from "@medusajs/ui"
import { useQueryClient } from "@tanstack/react-query"
import { ReactFlowProvider } from "@xyflow/react"
import { useEffect, useMemo, useRef, useState } from "react"
import { Link, useBlocker, useNavigate, useParams, useSearchParams } from "react-router-dom"
import { sdk } from "../../../lib/sdk"
import { AutomationCanvas, type EditHandlers, type Positions } from "../../../components/flow/canvas"
import { NodeDetail, RunSummary } from "../../../components/flow/detail-panel"
import { NodeEditor } from "../../../components/flow/node-editor"
import { RunLog } from "../../../components/flow/run-log"
import { TestRunPanel } from "../../../components/flow/test-panel"
import { Palette, type PaletteItem } from "../../../components/flow/palette"
import { TriggerSettings } from "../../../components/trigger-settings"
import { VersionPanel } from "../../../components/flow/version-panel"
import {
  savedLayout,
  useAutomation,
  useAutomationRuns,
  useAutomationVersion,
  useAutomationVersions,
  useAutomationRun,
  useRestoreVersion,
  useNodeTypes,
  useRetryRun,
  useSaveAutomation,
  useWorkflowCatalog,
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
import { NODE_WIDTH, X_GAP, layoutGraph } from "../../../lib/layout"
import type { AutomationGraph } from "../../../../types"
import { latestByNode, nodeState } from "../../../lib/run-status"

const NO_RUN = "none"

const runColor = (status: string) =>
  status === "success" ? "green" : status === "failed" ? "red" : "orange"

const AutomationPage = () => {
  const { id = "" } = useParams()
  const [searchParams, setSearchParams] = useSearchParams()
  const automation = useAutomation(id)
  const runs = useAutomationRuns(id)
  const nodeTypes = useNodeTypes()
  const workflows = useWorkflowCatalog()

  const save = useSaveAutomation(id)

  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const prompt = usePrompt()
  const [deleting, setDeleting] = useState(false)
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
  const [selectedId, setSelectedId] = useState<string | null>(null)
  // while editing, the changes live here until they are saved
  const [draft, setDraft] = useState<AutomationGraph | null>(null)
  const [draftPositions, setDraftPositions] = useState<Positions>({})
  const [problems, setProblems] = useState<GraphProblems | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [switching, setSwitching] = useState(false)
  // what the side panel shows when no node is selected
  const [panel, setPanel] = useState<"test" | "history" | null>(null)
  // a version chosen in the history; otherwise the run's own version, else the current one
  const [viewVersion, setViewVersion] = useState<number | null>(null)
  const restore = useRestoreVersion(id)

  const editing = draft !== null
  // nodes moved since editing began count as unsaved too
  const [moved, setMoved] = useState(false)
  const unsaved =
    draft !== null && (moved || !sameGraph(draft, automation.data?.automation.graph ?? draft))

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

  const handlers = useMemo<EditHandlers>(
    () => ({
      onMove: (nodeId, position) => {
        setMoved(true)
        setDraftPositions((prev) => ({ ...prev, [nodeId]: position }))
      },
      onConnect: (connection) =>
        setDraft((prev) => {
          if (!prev) return prev
          const problem = connectionProblem(prev, connection)
          if (problem) {
            setNotice(problem)
            return prev
          }
          setNotice(null)
          return addConnection(prev, connection)
        }),
      onDeleteNodes: (ids) => {
        setDraft((prev) => (prev ? removeNodes(prev, ids) : prev))
        setSelectedId((current) => (current && ids.includes(current) ? null : current))
      },
      onDeleteConnections: (keys) => setDraft((prev) => (prev ? removeConnections(prev, keys) : prev)),
      onDrop: (item, position) => {
        setDraft((prev) => {
          if (!prev) return prev
          const added = addNode(prev, item)
          setDraftPositions((p) => ({ ...p, [added.node.id]: position }))
          setSelectedId(added.node.id)
          return added.graph
        })
      },
    }),
    []
  )

  // a run chosen from the runs page may be older than the ones listed here
  const asked = useAutomationRun(id, choice && choice !== NO_RUN && !(runs.data?.runs ?? []).some((r) => r.id === choice) ? choice : undefined)
  const runList = asked.data && !(runs.data?.runs ?? []).some((r) => r.id === asked.data.run.id) ? [asked.data.run, ...(runs.data?.runs ?? [])] : runs.data?.runs ?? []
  // the newest run is shown until one is chosen
  // from the list's "in progress" badge (?run=active): the newest run that has not finished
  const wantsActive = searchParams.get("run") === "active"
  const unfinished = runList.find((r) => r.status === "running" || r.status === "waiting")
  const run =
    choice === NO_RUN
      ? undefined
      : runList.find((r) => r.id === choice) ??
        (choice ? undefined : (wantsActive ? unfinished : undefined) ?? runList[0])

  // Retry: continues a failed simple-mode run from the node that failed. Durable runs are rolled
  // back when they fail, so there is nothing to continue from.
  const retry = useRetryRun(id)
  const runItems = run?.node_runs?.items ?? []
  const canRetry =
    !editing &&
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

  const currentVersion = automation.data?.automation.version
  const wantedVersion = draft
    ? undefined
    : viewVersion ?? (run?.version != null && run.version !== currentVersion ? run.version : undefined)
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

  // coming from "New automation": open straight into edit mode, once the data is in
  const startRef = useRef<() => void>()
  const loaded = Boolean(automation.data) && !nodeTypes.isLoading
  useEffect(() => {
    if (loaded && searchParams.get("edit")) {
      startRef.current?.()
      setSearchParams({}, { replace: true })
    }
  }, [loaded, searchParams, setSearchParams])

  // the node types say which outputs a node has; drawing before they are known
  // would leave connections without a handle to attach to
  if (automation.isLoading || nodeTypes.isLoading) {
    return <Container><Text className="text-ui-fg-subtle">Loading…</Text></Container>
  }
  if (automation.isError || !automation.data) {
    return (
      <Container>
        <Text className="text-ui-fg-error">
          {(automation.error as Error | null)?.message ?? "Automation not found"}
        </Text>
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

  const startEditing = () => {
    setPanel(null)
    setViewVersion(null)
    const known = new Set(a.graph.nodes.map((n) => n.id))
    const saved = savedLayout(a)
    const placed: Positions = { ...layoutGraph(a.graph).positions }
    for (const [nodeId, position] of Object.entries(saved)) {
      if (known.has(nodeId)) placed[nodeId] = position
    }
    setMoved(false)
    setDraft(structuredClone(a.graph))
    setDraftPositions(placed)
    setProblems(null)
    setNotice(null)
    setSelectedId(null)
  }

  startRef.current = startEditing

  const stopEditing = () => {
    setMoved(false)
    setDraft(null)
    setProblems(null)
    setNotice(null)
    setSelectedId(null)
  }

  const changed = Boolean(draft) && !sameGraph(draft!, a.graph)
  // Cancel with unsaved edits asks first
  const cancelEditing = () => {
    if (!unsaved || window.confirm("Discard your changes?")) stopEditing()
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
    const layout: Positions = {}
    for (const node of draft.nodes) {
      const position = draftPositions[node.id]
      if (position) layout[node.id] = { x: Math.round(position.x), y: Math.round(position.y) }
    }
    save.mutate(
      { graph: changed ? draft : undefined, layout, metadata: a.metadata },
      {
        onSuccess: stopEditing,
        onError: (error) => setProblems(splitProblems((error as Error).message, draft)),
      }
    )
  }

  const addFromPalette = (item: PaletteItem) => {
    if (!draft) return
    // new nodes go to the right of everything already placed
    const xs = draft.nodes.map((n) => draftPositions[n.id]?.x ?? 0)
    const anchor = selectedId ? draftPositions[selectedId] : undefined
    const added = addNode(draft, item)
    setDraft(added.graph)
    setDraftPositions((prev) => ({
      ...prev,
      [added.node.id]: { x: Math.max(0, ...xs) + NODE_WIDTH + X_GAP, y: anchor?.y ?? 0 },
    }))
    setSelectedId(added.node.id)
  }

  const shown = draft ? { ...a, graph: draft } : versionGraph ? { ...a, graph: versionGraph } : a
  const selectedNode = draft?.nodes.find((n) => n.id === selectedId)

  return (
    <Container className="divide-y p-0">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 px-6 py-4">
        <Link to="/automations" className="text-ui-fg-subtle" aria-label="Back to automations" style={{ display: "flex" }}>
          <ChevronLeft />
        </Link>
        <Heading>{a.name}</Heading>
        <StatusBadge color={a.is_active ? "green" : "grey"}>{a.is_active ? "Active" : "Inactive"}</StatusBadge>
        <Badge size="2xsmall">{a.execution_mode} · v{a.version}</Badge>

        {editing ? (
          <div style={{ marginLeft: "auto", display: "flex", alignItems: "center", gap: 8 }}>
            <Text size="small" className="text-ui-fg-subtle">{changed ? "Unsaved changes" : "No changes"}</Text>
            <Button size="small" variant="secondary" onClick={() => setDraftPositions(layoutGraph(draft!).positions)}>
              Auto layout
            </Button>
            <Button size="small" variant="secondary" onClick={cancelEditing} disabled={save.isPending}>Cancel</Button>
            <Button size="small" onClick={onSave} isLoading={save.isPending}>Save</Button>
          </div>
        ) : (
          <div style={{ marginLeft: "auto", display: "flex", alignItems: "center", gap: 12 }}>
            <div style={{ width: 300 }}>
              <Select
            size="small"
            value={run?.id ?? NO_RUN}
            onValueChange={(value) => {
              setChoice(value)
              setViewVersion(null)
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
            <Button size="small" variant={panel === "test" ? "primary" : "secondary"} onClick={() => { setPanel((p) => (p === "test" ? null : "test")); setSelectedId(null) }}>
              Test run
            </Button>
            <Button size="small" variant={panel === "history" ? "primary" : "secondary"} onClick={() => { setPanel((p) => (p === "history" ? null : "history")); setSelectedId(null) }}>
              History
            </Button>
            <TriggerSettings automation={a} />
            <Button size="small" variant="secondary" onClick={startEditing}>Edit</Button>
            <Button size="small" variant="danger" isLoading={deleting} onClick={() => deleteAutomation(a.name)}>Delete</Button>
          </div>
        )}
      </div>

      {(problems?.general.length || notice) && (
        <div className="px-6 py-2" style={{ display: "flex", flexDirection: "column", gap: 2 }}>
          {notice && <Text size="small" className="text-ui-fg-error">{notice}</Text>}
          {problems?.general.map((problem) => (
            <Text key={problem} size="small" className="text-ui-fg-error">{problem}</Text>
          ))}
        </div>
      )}

      {!editing && wantedVersion !== undefined && wantedVersion !== a.version && (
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
                      onSuccess: () => {
                        setViewVersion(null)
                        toast.success(`Version ${drawnVersion} restored as a new version`)
                      },
                      onError: (error) => toast.error((error as Error).message),
                    })
                  }
                }}
              >
                Restore this version
              </Button>
              <Button size="small" variant="transparent" onClick={() => setViewVersion(null)}>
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
              nodeRuns={editing ? undefined : overlayRun ? shownItems : undefined}
              nodeInfo={nodeInfo}
              workflowInfo={workflowInfo}
              selectedId={selectedId}
              onSelect={setSelectedId}
              positions={editing ? draftPositions : savedLayout(a)}
              errors={problems?.byNode}
              edit={editing ? handlers : undefined}
              runStatus={editing ? undefined : replaying ? "running" : overlayRun?.status}
              waitingUntil={editing ? undefined : overlayRun?.waiting_until}
            />
          </ReactFlowProvider>
        </div>
        <div style={{ width: 360, flex: "none", overflowY: "auto", padding: 20, borderLeft: "1px solid var(--border-base, #e4e4e7)" }}>
          {editing ? (
            selectedNode ? (
              <NodeEditor
                key={selectedNode.id}
                node={selectedNode}
                graph={draft!}
                run={run}
                variables={a.variables}
                nodeInfo={nodeInfo}
                durable={a.execution_mode === "durable"}
                problems={problems?.byNode.get(selectedNode.id)}
                automationId={a.id}
                onSwitchDurable={() => switchMode("durable")}
                switching={switching}
                onChange={(patch) => setDraft((prev) => (prev ? updateNode(prev, selectedNode.id, patch) : prev))}
                onDelete={() => handlers.onDeleteNodes([selectedNode.id])}
              />
            ) : (
              <Text size="small" className="text-ui-fg-subtle">
                Select a node to edit it. Drag from a node's right dot to another node to connect them; select a
                connection or node and press Backspace to delete it, or hover a connection and press its ×.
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
            />
          ) : panel === "history" ? (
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
          ) : panel === "test" ? (
            <TestRunPanel
              automation={a}
              lastRun={runList[0]}
              onStarted={(started) => {
                setChoice(started.id)
                setSelectedId(null)
                setPlay(started.id)
              }}
            />
          ) : (
            <RunSummary automation={shown} run={overlayRun ?? run} switching={switching} onSwitchMode={switchMode} />
          )}
        </div>
      </div>

      {!editing && run && (
        <RunLog run={run} selectedId={selectedId} onSelect={setSelectedId} />
      )}

      {!editing && runList.length > 0 && (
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

export default AutomationPage
