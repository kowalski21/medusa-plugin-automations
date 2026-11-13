import { ChevronLeft } from "@medusajs/icons"
import {
  Badge,
  Button,
  Container,
  Heading,
  Input,
  Select,
  StatusBadge,
  Table,
  Text,
} from "@medusajs/ui"
import { keepPreviousData, useQuery } from "@tanstack/react-query"
import { useEffect, useState } from "react"
import { Link, useNavigate } from "react-router-dom"
import { sdk } from "../../../lib/sdk"

type RunRow = {
  id: string
  status: "running" | "waiting" | "success" | "failed"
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
const COLOR = { success: "green", failed: "red", running: "orange", waiting: "grey" } as const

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

const RunsPage = () => {
  const navigate = useNavigate()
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

  const filtered = Boolean(q) || status !== ANY || range !== ANY

  const { data, isLoading, isError, error } = useQuery({
    queryKey: ["automation-runs-all", { q, status, window_, page }],
    placeholderData: keepPreviousData,
    // follows runs that have not finished
    refetchInterval: (query) =>
      query.state.data?.runs.some((r) => r.status === "running" || r.status === "waiting") ? 3000 : false,
    queryFn: () =>
      sdk.client.fetch<{ runs: RunRow[]; count: number; retention_days: number | null }>("/admin/automation-runs", {
        query: {
          limit: PAGE_SIZE,
          offset: page * PAGE_SIZE,
          ...(q ? { q } : {}),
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

  const clear = () => {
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
              <Table.HeaderCell>Started</Table.HeaderCell>
              <Table.HeaderCell>Automation</Table.HeaderCell>
              <Table.HeaderCell>Status</Table.HeaderCell>
              <Table.HeaderCell>Trigger</Table.HeaderCell>
              <Table.HeaderCell>Took</Table.HeaderCell>
              <Table.HeaderCell>Result</Table.HeaderCell>
            </Table.Row>
          </Table.Header>
          <Table.Body>
            {runs.map((run) => (
              <Table.Row
                key={run.id}
                className="cursor-pointer"
                onClick={() => navigate(`/automations/${run.automation_id}?run=${run.id}`)}
              >
                <Table.Cell><Text size="small">{new Date(run.created_at).toLocaleString()}</Text></Table.Cell>
                <Table.Cell>
                  <Text size="small" weight="plus">{run.automation_name ?? run.automation_id}</Text>
                  <Text size="xsmall" className="text-ui-fg-subtle">{run.execution_mode} · v{run.version ?? "?"}</Text>
                </Table.Cell>
                <Table.Cell><StatusBadge color={COLOR[run.status]}>{run.status}</StatusBadge></Table.Cell>
                <Table.Cell>
                  <Badge size="2xsmall">{run.trigger?.name === "failure" ? "failure handler" : run.trigger?.type}</Badge>
                  {run.trigger?.retry_of && <Badge size="2xsmall" className="ml-1">retry</Badge>}
                </Table.Cell>
                <Table.Cell><Text size="small">{took(run)}</Text></Table.Cell>
                <Table.Cell>
                  <Text size="small" className={run.error ? "text-ui-fg-error" : "text-ui-fg-muted"} style={{ maxWidth: 360, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={run.error ?? undefined}>
                    {run.error ?? "—"}
                  </Text>
                </Table.Cell>
              </Table.Row>
            ))}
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

export default RunsPage
