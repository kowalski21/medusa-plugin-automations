import { ChevronLeft, EllipsisHorizontal, XCircle } from "@medusajs/icons"
import { withAutomationQueryClient } from "../../../components/query-provider"
import {
  Badge,
  Button,
  Checkbox,
  Container,
  DropdownMenu,
  Heading,
  IconButton,
  Input,
  Select,
  Table,
  Text,
  Tooltip,
  toast,
  usePrompt,
} from "@medusajs/ui"
import { keepPreviousData, useQuery } from "@tanstack/react-query"
import { useEffect, useState } from "react"
import { Link, useNavigate, useSearchParams } from "react-router-dom"
import { StatusDot, relativeTime } from "../../../components/run-status-dot"
import { useBulkRuns, useCancelRun } from "../../../lib/api"
import { sdk } from "../../../lib/sdk"

type RunRow = {
  id: string
  status: "running" | "waiting" | "success" | "failed" | "canceled"
  error: string | null
  execution_mode: "simple" | "durable"
  version: number | null
  trigger: { type: string; name?: string; retry_of?: string }
  created_at: string
  finished_at: string | null
  automation_id: string
  automation_name: string | null
}

const PAGE_SIZE = 20
const ANY = "any"
const CUSTOM = "custom"
const inFlight = (run: { status: string }) => run.status === "running" || run.status === "waiting"

/** Presets for "when": how far back to look. */
const RANGES: { value: string; label: string; ms: number }[] = [
  { value: "1h", label: "Last hour", ms: 3_600_000 },
  { value: "24h", label: "Last 24 hours", ms: 86_400_000 },
  { value: "7d", label: "Last 7 days", ms: 7 * 86_400_000 },
  { value: "30d", label: "Last 30 days", ms: 30 * 86_400_000 },
]

const startOfDay = (date: string) => new Date(`${date}T00:00:00`).toISOString()
const endOfDay = (date: string) => new Date(`${date}T23:59:59.999`).toISOString()

const took = (run: RunRow) =>
  run.finished_at
    ? (() => {
        const ms = new Date(run.finished_at).getTime() - new Date(run.created_at).getTime()
        return ms < 1000 ? `${ms} ms` : ms < 60_000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.round(ms / 60_000)} min`
      })()
    : "—"

const LIVE_DOT_CSS = `
.automation-live-dot { animation: automation-live 1.4s ease-out infinite; }
@keyframes automation-live { 0% { box-shadow: 0 0 0 0 rgba(245,158,11,.6); } 70% { box-shadow: 0 0 0 6px rgba(245,158,11,0); } 100% { box-shadow: 0 0 0 0 rgba(245,158,11,0); } }
@media (prefers-reduced-motion: reduce) { .automation-live-dot { animation: none; } }
`

const RunsPage = () => {
  const navigate = useNavigate()
  const confirm = usePrompt()
  const [searchParams, setSearchParams] = useSearchParams()
  // `?automation=<id>` narrows the list to one automation (the editor's "All runs" button)
  const automationId = searchParams.get("automation") ?? ""
  const bulk = useBulkRuns()
  const stopOne = useCancelRun()
  const [picked, setPicked] = useState<Set<string>>(new Set())
  const [search, setSearch] = useState("")
  const [q, setQ] = useState("")
  const [status, setStatus] = useState(ANY)
  const [range, setRange] = useState(ANY)
  const [fromDate, setFromDate] = useState("")
  const [toDate, setToDate] = useState("")
  const [page, setPage] = useState(0)

  useEffect(() => {
    const timer = setTimeout(() => {
      setQ(search.trim())
      setPage(0)
    }, 300)
    return () => clearTimeout(timer)
  }, [search])

  // the time window, worked out when the filter changes rather than on every render
  const [window_, setWindow] = useState<{ from?: string; to?: string }>({})
  useEffect(() => {
    if (range === ANY) setWindow({})
    else if (range === CUSTOM) {
      setWindow({
        ...(fromDate ? { from: startOfDay(fromDate) } : {}),
        ...(toDate ? { to: endOfDay(toDate) } : {}),
      })
    } else {
      const preset = RANGES.find((r) => r.value === range)!
      setWindow({ from: new Date(Date.now() - preset.ms).toISOString() })
    }
    setPage(0)
  }, [range, fromDate, toDate])

  const filtered = Boolean(q) || status !== ANY || range !== ANY || Boolean(automationId)

  const { data, isLoading, isError, error } = useQuery({
    queryKey: ["automation-runs-all", { q, status, window_, page, automationId }],
    placeholderData: keepPreviousData,
    // follows runs that have not finished
    refetchInterval: (query) =>
      query.state.data?.runs.some(inFlight) ? 3000 : false,
    queryFn: () =>
      sdk.client.fetch<{ runs: RunRow[]; count: number; retention_days: number | null }>("/admin/automation-runs", {
        query: {
          limit: PAGE_SIZE,
          offset: page * PAGE_SIZE,
          ...(q ? { q } : {}),
          ...(automationId ? { automation_id: automationId } : {}),
          ...(status !== ANY ? { status } : {}),
          ...window_,
        },
      }),
  })

  const retention = data?.retention_days
  const runs = data?.runs ?? []
  const count = data?.count ?? 0
  const pageCount = Math.max(1, Math.ceil(count / PAGE_SIZE))

  useEffect(() => {
    if (data && page > 0 && page >= pageCount) setPage(pageCount - 1)
  }, [data, page, pageCount])

  // what is ticked belongs to the list that is shown
  useEffect(() => setPicked(new Set()), [q, status, window_, page, automationId])
  const pickedRuns = runs.filter((r) => picked.has(r.id))
  const stoppable = pickedRuns.filter(inFlight)
  const removable = pickedRuns.filter((r) => !inFlight(r))
  const toggle = (id: string) =>
    setPicked((current) => {
      const next = new Set(current)
      next.has(id) ? next.delete(id) : next.add(id)
      return next
    })
  const allPicked = runs.length > 0 && runs.every((r) => picked.has(r.id))

  const stopPicked = async () => {
    const ok = await confirm({
      title: `Stop ${stoppable.length} run${stoppable.length === 1 ? "" : "s"}?`,
      description: "They stop where they are. What their nodes already did is not undone.",
      confirmText: "Stop",
      cancelText: "Cancel",
    })
    if (!ok) return
    bulk.mutate(
      { action: "cancel", ids: stoppable.map((r) => r.id) },
      { onSuccess: (r) => { toast.success(`Stopped ${r.done}`); setPicked(new Set()) }, onError: (e) => toast.error((e as Error).message) }
    )
  }
  const deletePicked = async () => {
    const ok = await confirm({
      title: `Delete ${removable.length} run${removable.length === 1 ? "" : "s"}?`,
      description: "Their logs are removed for good.",
      confirmText: "Delete",
      cancelText: "Cancel",
    })
    if (!ok) return
    bulk.mutate(
      { action: "delete", ids: removable.map((r) => r.id) },
      { onSuccess: (r) => { toast.success(`Deleted ${r.done}`); setPicked(new Set()) }, onError: (e) => toast.error((e as Error).message) }
    )
  }

  const clear = () => {
    if (automationId) setSearchParams({})
    setSearch("")
    setQ("")
    setStatus(ANY)
    setRange(ANY)
    setFromDate("")
    setToDate("")
    setPage(0)
  }

  return (
    <Container className="divide-y p-0">
      <style>{LIVE_DOT_CSS}</style>
      <div className="flex items-center justify-between px-6 py-4">
        <div className="flex items-center gap-x-3">
          <Link to="/automations" className="text-ui-fg-subtle" aria-label="Back to automations" style={{ display: "flex" }}>
            <ChevronLeft />
          </Link>
          <div>
            <Heading>Runs</Heading>
            <Text size="small" className="text-ui-fg-subtle">Every run of every automation, newest first.
              {retention ? ` Finished runs are deleted after ${retention} days.` : ""}
            </Text>
          </div>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2 px-6 py-3">
        <div className="w-64">
          <Input
            size="small"
            type="search"
            placeholder="Search automation, run id or error"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
        <div className="w-36">
          <Select size="small" value={status} onValueChange={(v) => { setStatus(v); setPage(0) }}>
            <Select.Trigger><Select.Value placeholder="Status" /></Select.Trigger>
            <Select.Content>
              <Select.Item value={ANY}>Any status</Select.Item>
              <Select.Item value="failed">Failed</Select.Item>
              <Select.Item value="success">Success</Select.Item>
              <Select.Item value="running">Running</Select.Item>
              <Select.Item value="waiting">Waiting</Select.Item>
              <Select.Item value="canceled">Canceled</Select.Item>
            </Select.Content>
          </Select>
        </div>
        <div className="w-40">
          <Select size="small" value={range} onValueChange={setRange}>
            <Select.Trigger><Select.Value placeholder="When" /></Select.Trigger>
            <Select.Content>
              <Select.Item value={ANY}>Any time</Select.Item>
              {RANGES.map((r) => <Select.Item key={r.value} value={r.value}>{r.label}</Select.Item>)}
              <Select.Item value={CUSTOM}>Custom dates…</Select.Item>
            </Select.Content>
          </Select>
        </div>
        {range === CUSTOM && (
          <>
            <Input size="small" type="date" aria-label="From" value={fromDate} max={toDate || undefined} onChange={(e) => setFromDate(e.target.value)} style={{ width: 150 }} />
            <Text size="small" className="text-ui-fg-subtle">to</Text>
            <Input size="small" type="date" aria-label="To" value={toDate} min={fromDate || undefined} onChange={(e) => setToDate(e.target.value)} style={{ width: 150 }} />
          </>
        )}
        {filtered && <Button size="small" variant="transparent" onClick={clear}>Clear</Button>}
        {automationId && <Badge size="2xsmall">one automation</Badge>}
        {picked.size > 0 && (
          <>
            <Text size="small" className="text-ui-fg-subtle">{picked.size} selected</Text>
            {stoppable.length > 0 && <Button size="small" variant="secondary" isLoading={bulk.isPending} onClick={stopPicked}>Stop {stoppable.length}</Button>}
            {removable.length > 0 && <Button size="small" variant="danger" isLoading={bulk.isPending} onClick={deletePicked}>Delete {removable.length}</Button>}
          </>
        )}
        {data && <Text size="small" className="ml-auto text-ui-fg-subtle">{count} run{count === 1 ? "" : "s"}</Text>}
      </div>

      {isLoading && <div className="px-6 py-8"><Text className="text-ui-fg-subtle">Loading…</Text></div>}
      {isError && <div className="px-6 py-8"><Text className="text-ui-fg-error">{(error as Error).message}</Text></div>}
      {!isLoading && !isError && runs.length === 0 && (
        <div className="px-6 py-8">
          <Text className="text-ui-fg-subtle">{filtered ? "No runs match these filters." : "Nothing has run yet."}</Text>
        </div>
      )}

      {runs.length > 0 && (
        <Table>
          <Table.Header>
            <Table.Row>
              <Table.HeaderCell style={{ width: 32 }}>
                <Checkbox
                  aria-label="Select all runs on this page"
                  checked={allPicked ? true : picked.size ? "indeterminate" : false}
                  onCheckedChange={() => setPicked(allPicked ? new Set() : new Set(runs.map((r) => r.id)))}
                />
              </Table.HeaderCell>
              <Table.HeaderCell>Automation</Table.HeaderCell>
              <Table.HeaderCell>Status</Table.HeaderCell>
              <Table.HeaderCell>Trigger</Table.HeaderCell>
              <Table.HeaderCell>Started</Table.HeaderCell>
              <Table.HeaderCell>Took</Table.HeaderCell>
              <Table.HeaderCell>Result</Table.HeaderCell>
              <Table.HeaderCell />
            </Table.Row>
          </Table.Header>
          <Table.Body>
            {runs.map((run) => {
              const stop = (e: React.SyntheticEvent) => e.stopPropagation()
              const open = () => navigate(`/automations/${run.automation_id}?run=${run.id}`)
              const via = run.trigger?.name === "failure" ? "failure handler" : run.trigger?.type ?? "manual"
              return (
                <Table.Row key={run.id} className="cursor-pointer" onClick={open}>
                  <Table.Cell onClick={stop}>
                    <Checkbox aria-label={`Select run ${run.id}`} checked={picked.has(run.id)} onCheckedChange={() => toggle(run.id)} />
                  </Table.Cell>
                  <Table.Cell>
                    <Text size="small" weight="plus">{run.automation_name ?? run.automation_id}</Text>
                    <Text size="xsmall" className="text-ui-fg-subtle" style={{ whiteSpace: "nowrap" }}>{run.execution_mode} · v{run.version ?? "?"}</Text>
                  </Table.Cell>
                  <Table.Cell><StatusDot status={run.status} /></Table.Cell>
                  <Table.Cell>
                    <span style={{ display: "inline-flex", alignItems: "center", gap: 4, whiteSpace: "nowrap" }}>
                      <Badge size="2xsmall">{via}</Badge>
                      {run.trigger?.retry_of && <Badge size="2xsmall">retry</Badge>}
                    </span>
                  </Table.Cell>
                  <Table.Cell>
                    <Tooltip content={new Date(run.created_at).toLocaleString()}>
                      <span><Text size="small" style={{ whiteSpace: "nowrap" }}>{relativeTime(run.created_at)}</Text></span>
                    </Tooltip>
                  </Table.Cell>
                  <Table.Cell><Text size="small" style={{ whiteSpace: "nowrap" }}>{took(run)}</Text></Table.Cell>
                  <Table.Cell>
                    <Text
                      size="small"
                      className={run.error && run.status !== "canceled" ? "text-ui-fg-error" : "text-ui-fg-muted"}
                      style={{ maxWidth: 320, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}
                      title={run.error ?? undefined}
                    >
                      {run.error ?? "—"}
                    </Text>
                  </Table.Cell>
                  <Table.Cell onClick={stop}>
                    <div className="flex items-center justify-end gap-x-1">
                      {inFlight(run) && (
                        <Tooltip content="Stop this run">
                          <IconButton
                            size="small"
                            variant="transparent"
                            aria-label={`Stop run ${run.id}`}
                            isLoading={stopOne.isPending && stopOne.variables?.runId === run.id}
                            onClick={() =>
                              stopOne.mutate(
                                { automationId: run.automation_id, runId: run.id },
                                { onSuccess: () => toast.success("Run stopped"), onError: (e) => toast.error((e as Error).message) }
                              )
                            }
                          >
                            <XCircle />
                          </IconButton>
                        </Tooltip>
                      )}
                      <DropdownMenu>
                        <DropdownMenu.Trigger asChild>
                          <IconButton size="small" variant="transparent" aria-label={`More actions for run ${run.id}`}>
                            <EllipsisHorizontal />
                          </IconButton>
                        </DropdownMenu.Trigger>
                        <DropdownMenu.Content align="end">
                          <DropdownMenu.Item onClick={open}>Open run</DropdownMenu.Item>
                          <DropdownMenu.Item onClick={() => navigate(`/automations/${run.automation_id}`)}>Open automation</DropdownMenu.Item>
                          <DropdownMenu.Item onClick={() => navigate(`/automations/runs?automation=${run.automation_id}`)}>Only this automation</DropdownMenu.Item>
                          <DropdownMenu.Item onClick={() => navigator.clipboard?.writeText(run.id)}>Copy run id</DropdownMenu.Item>
                          {inFlight(run) ? (
                            <>
                              <DropdownMenu.Separator />
                              <DropdownMenu.Item onClick={() => stopOne.mutate({ automationId: run.automation_id, runId: run.id }, { onSuccess: () => toast.success("Run stopped") })}>Stop</DropdownMenu.Item>
                            </>
                          ) : (
                            <>
                              <DropdownMenu.Separator />
                              <DropdownMenu.Item
                                className="text-ui-fg-error"
                                onClick={async () => {
                                  const ok = await confirm({ title: "Delete this run?", description: "Its log is removed for good.", confirmText: "Delete", cancelText: "Cancel" })
                                  if (ok) bulk.mutate({ action: "delete", ids: [run.id] }, { onSuccess: () => toast.success("Run deleted") })
                                }}
                              >
                                Delete…
                              </DropdownMenu.Item>
                            </>
                          )}
                        </DropdownMenu.Content>
                      </DropdownMenu>
                    </div>
                  </Table.Cell>
                </Table.Row>
              )
            })}
          </Table.Body>
        </Table>
      )}

      {count > 0 && (
        <Table.Pagination
          count={count}
          pageSize={PAGE_SIZE}
          pageIndex={page}
          pageCount={pageCount}
          canPreviousPage={page > 0}
          canNextPage={page < pageCount - 1}
          previousPage={() => setPage((p) => Math.max(0, p - 1))}
          nextPage={() => setPage((p) => Math.min(pageCount - 1, p + 1))}
        />
      )}
    </Container>
  )
}

export default withAutomationQueryClient(RunsPage)
