import { defineRouteConfig } from "@medusajs/admin-sdk"
import { Bolt, Clock, EllipsisHorizontal, GlobeEurope, PlaySolid } from "@medusajs/icons"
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
  Switch,
  Table,
  Text,
  Tooltip,
  toast,
  usePrompt,
} from "@medusajs/ui"
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useEffect, useState } from "react"
import { Link, useNavigate } from "react-router-dom"
import { triggersOf, type TriggerConfig } from "../../../triggers"
import { CreateAutomation } from "../../components/create-automation"
import { MoreMenu } from "../../components/more-menu"
import { StatusDot, relativeTime } from "../../components/run-status-dot"
import { downloadJson } from "../../lib/download"
import { fileNameFor, toCreateBody, toFile } from "../../lib/automation-file"
import { savedNotes } from "../../lib/notes"
import { savedLayout, useApprovals, type Automation as FullAutomation } from "../../lib/api"
import { sdk } from "../../lib/sdk"
import { withAutomationQueryClient } from "../../components/query-provider"

type LastRun = {
  id: string
  status: "running" | "waiting" | "success" | "failed" | "canceled"
  error: string | null
  created_at: string
  finished_at: string | null
}

type Automation = FullAutomation & {
  /** Runs executing a step now, and runs parked on a wait. */
  running_runs: number
  waiting_runs: number
  /** Waiting runs that need a person to approve or reject. */
  awaiting_approval: number
  last_run: LastRun | null
}

type RunResult = { run: { id: string; status: string; error: string | null } }

const LIVE_DOT_CSS = `
.automation-live-dot { animation: automation-live 1.4s ease-out infinite; }
@keyframes automation-live { 0% { box-shadow: 0 0 0 0 rgba(245,158,11,.6); } 70% { box-shadow: 0 0 0 6px rgba(245,158,11,0); } 100% { box-shadow: 0 0 0 0 rgba(245,158,11,0); } }
@media (prefers-reduced-motion: reduce) { .automation-live-dot { animation: none; } }
`
const QUERY_KEY = ["automations"]
const PAGE_SIZE = 20
const ALL = "all"
const IN_PROGRESS = "in_progress"

const triggerText = (t: TriggerConfig) =>
  t.type === "event" ? t.event || "event" : t.type === "cron" ? t.cron : "webhook"

/** The first trigger on one line, with the others behind a "+N". Never wraps. */
function TriggerCell({ automation }: { automation: Automation }) {
  const triggers = triggersOf(automation as any)
  if (!triggers.length) {
    return <Text size="small" className="text-ui-fg-subtle" style={{ whiteSpace: "nowrap" }}>manual</Text>
  }
  const first = triggers[0]
  const Icon = first.type === "cron" ? Clock : first.type === "webhook" ? GlobeEurope : Bolt
  const rest = triggers.slice(1)
  return (
    <span style={{ display: "inline-flex", alignItems: "center", gap: 6, whiteSpace: "nowrap", maxWidth: 260 }}>
      <span style={{ display: "flex", color: "var(--fg-muted, #a1a1aa)" }}><Icon /></span>
      <Text size="small" style={{ overflow: "hidden", textOverflow: "ellipsis", fontFamily: "'JetBrains Mono', ui-monospace, Menlo, monospace", fontSize: 12 }} title={triggerText(first)}>
        {triggerText(first)}
      </Text>
      {rest.length > 0 && (
        <Tooltip content={rest.map(triggerText).join(", ")}>
          <span><Badge size="2xsmall">+{rest.length}</Badge></span>
        </Tooltip>
      )}
    </span>
  )
}

/** What happened last: the newest run, or what is going on now. */
function LastRunCell({ automation }: { automation: Automation }) {
  const run = automation.last_run
  if (!run) return <Text size="small" className="text-ui-fg-muted">never run</Text>
  const when = run.status === "running" || run.status === "waiting" ? relativeTime(run.created_at) : relativeTime(run.finished_at ?? run.created_at)
  return (
    <div className="flex flex-col" style={{ minWidth: 0 }}>
      <Link to={`/automations/${automation.id}?run=${run.id}`} onClick={(e) => e.stopPropagation()} className="hover:underline">
        <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
          <StatusDot status={run.status} />
          <Text size="small" className="text-ui-fg-subtle" style={{ whiteSpace: "nowrap" }}>· {when}</Text>
        </span>
      </Link>
      {automation.awaiting_approval > 0 ? (
        <Link to="/automations/approvals" onClick={(e) => e.stopPropagation()} className="text-ui-fg-interactive" style={{ fontSize: 12 }}>
          {automation.awaiting_approval} need{automation.awaiting_approval === 1 ? "s" : ""} approval →
        </Link>
      ) : run.status === "failed" && run.error ? (
        <Text size="xsmall" className="text-ui-fg-error" style={{ maxWidth: 260, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={run.error}>
          {run.error}
        </Text>
      ) : automation.running_runs + automation.waiting_runs > 1 ? (
        <Text size="xsmall" className="text-ui-fg-subtle">{automation.running_runs + automation.waiting_runs} in progress</Text>
      ) : null}
    </div>
  )
}

const AutomationsPage = () => {
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const prompt = usePrompt()
  const approvals = useApprovals()

  const [search, setSearch] = useState("")
  const [q, setQ] = useState("")
  const [trigger, setTrigger] = useState(ALL)
  const [status, setStatus] = useState(ALL)
  const [activity, setActivity] = useState(ALL)
  const [page, setPage] = useState(0)
  const [picked, setPicked] = useState<Set<string>>(new Set())

  // the list is searched on the server once typing pauses
  useEffect(() => {
    const timer = setTimeout(() => {
      setQ(search.trim())
      setPage(0)
    }, 300)
    return () => clearTimeout(timer)
  }, [search])

  const filtered = Boolean(q) || trigger !== ALL || status !== ALL || activity !== ALL

  const { data, isLoading, isError, error } = useQuery({
    queryKey: [...QUERY_KEY, { q, trigger, status, activity, page }],
    placeholderData: keepPreviousData,
    // refreshed while any run is unfinished, so the last run follows it; idle pages do not poll
    refetchInterval: (query) =>
      query.state.data?.automations.some((a) => a.running_runs + a.waiting_runs > 0) ? 3000 : false,
    queryFn: () =>
      sdk.client.fetch<{ automations: Automation[]; count: number }>("/admin/automations", {
        query: {
          limit: PAGE_SIZE,
          offset: page * PAGE_SIZE,
          ...(q ? { q } : {}),
          ...(trigger === "reusable" ? { reusable:"library" } : trigger !== ALL ? { trigger_type: trigger } : {}),
          ...(status !== ALL ? { status } : {}),
          ...(activity === IN_PROGRESS ? { in_progress: "true" } : {}),
        },
      }),
  })

  const automations = data?.automations ?? []
  const count = data?.count ?? 0
  const pageCount = Math.max(1, Math.ceil(count / PAGE_SIZE))

  // a page that no longer exists (after the last row was removed) steps back
  useEffect(() => {
    if (data && page > 0 && page >= pageCount) setPage(pageCount - 1)
  }, [data, page, pageCount])
  // what is ticked belongs to the list that is shown
  useEffect(() => setPicked(new Set()), [q, trigger, status, activity, page])

  const refresh = () => queryClient.invalidateQueries({ queryKey: QUERY_KEY })
  const fail = (e: Error) => toast.error(e.message)

  const toggle = useMutation({
    mutationFn: (v: { id: string; active: boolean }) =>
      sdk.client.fetch(`/admin/automations/${v.id}`, { method: "POST", body: { is_active: v.active } }),
    onSuccess: refresh,
    onError: fail,
  })

  const run = useMutation({
    mutationFn: (automation: Automation) =>
      sdk.client.fetch<RunResult>(`/admin/automations/${automation.id}/run`, { method: "POST", body: {} }),
    onSuccess: ({ run: result }) => {
      refresh()
      if (result.status === "success") toast.success("Automation ran successfully")
      else if (result.status === "canceled") toast.info("The run was stopped")
      else if (result.status === "failed") toast.error(result.error ?? "Automation failed")
      else toast.info(result.status === "waiting" ? "Automation started and is waiting" : "Automation started and is still running; open it to follow the run")
    },
    onError: fail,
  })

  const confirmDelete = async (items: Automation[]) => {
    const one = items.length === 1
    const ok = await prompt({
      title: one ? "Delete automation" : `Delete ${items.length} automations`,
      description: one
        ? `"${items[0].name}" and its run history will be deleted. This cannot be undone.`
        : "They and their run history will be deleted. This cannot be undone.",
      confirmText: "Delete",
      cancelText: "Cancel",
    })
    if (!ok) return
    const results = await Promise.allSettled(items.map((a) => sdk.client.fetch(`/admin/automations/${a.id}`, { method: "DELETE" })))
    const failed = results.filter((r) => r.status === "rejected").length
    if (failed) toast.error(`${failed} could not be deleted`)
    else toast.success(one ? "Automation deleted" : `${items.length} automations deleted`)
    setPicked(new Set())
    refresh()
  }

  const setActive = async (items: Automation[], active: boolean) => {
    const targets = items.filter((a) => a.is_active !== active)
    const results = await Promise.allSettled(
      targets.map((a) => sdk.client.fetch(`/admin/automations/${a.id}`, { method: "POST", body: { is_active: active } }))
    )
    const failed = results.filter((r) => r.status === "rejected").length
    if (failed) toast.error(`${failed} could not be ${active ? "activated" : "deactivated"}`)
    else toast.success(`${targets.length} ${active ? "activated" : "deactivated"}`)
    setPicked(new Set())
    refresh()
  }

  const duplicate = async (source: Automation) => {
    try {
      const file = toFile(source as any, savedLayout(source), savedNotes(source))
      const created = await sdk.client.fetch<{ automation: { id: string } }>("/admin/automations", {
        method: "POST",
        body: { ...toCreateBody(file, `${source.name} (copy)`), error_automation_id: source.error_automation_id ?? undefined },
      })
      refresh()
      toast.success("Duplicated. The copy is inactive")
      navigate(`/automations/${created.automation.id}`)
    } catch (e) {
      toast.error((e as Error).message)
    }
  }

  const pickedItems = automations.filter((a) => picked.has(a.id))
  const allPicked = automations.length > 0 && automations.every((a) => picked.has(a.id))
  const flip = (id: string) =>
    setPicked((current) => {
      const next = new Set(current)
      next.has(id) ? next.delete(id) : next.add(id)
      return next
    })
  const waitingApprovals = approvals.data?.approvals.length ?? 0

  return (
    <Container className="divide-y p-0">
      <style>{LIVE_DOT_CSS}</style>
      <div className="flex items-center justify-between px-6 py-4">
        <div>
          <Heading>Automations</Heading>
          <Text size="small" className="text-ui-fg-subtle">
            Flows that run on an event, a webhook, a schedule or by hand.
          </Text>
        </div>
        <div className="flex items-center gap-x-2">
          <Link to="/automations/runs">
            <Button size="small" variant="secondary">All runs</Button>
          </Link>
          <Link to="/automations/approvals">
            <Button size="small" variant="secondary">
              Approvals
              {waitingApprovals > 0 && <Badge size="2xsmall" color="orange" className="ml-1">{waitingApprovals}</Badge>}
            </Button>
          </Link>
          <MoreMenu />
          <CreateAutomation />
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2 px-6 py-3">
        <div className="w-64">
          <Input size="small" type="search" placeholder="Search name or description" value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>
        <div className="w-36">
          <Select size="small" value={trigger} onValueChange={(v) => { setTrigger(v); setPage(0) }}>
            <Select.Trigger><Select.Value placeholder="Trigger" /></Select.Trigger>
            <Select.Content>
              <Select.Item value={ALL}>Any trigger</Select.Item>
              <Select.Item value="reusable">Reusable library</Select.Item>
              <Select.Item value="manual">Manual</Select.Item>
              <Select.Item value="event">Event</Select.Item>
              <Select.Item value="webhook">Webhook</Select.Item>
              <Select.Item value="cron">Cron</Select.Item>
            </Select.Content>
          </Select>
        </div>
        <div className="w-32">
          <Select size="small" value={status} onValueChange={(v) => { setStatus(v); setPage(0) }}>
            <Select.Trigger><Select.Value placeholder="Status" /></Select.Trigger>
            <Select.Content>
              <Select.Item value={ALL}>Any status</Select.Item>
              <Select.Item value="active">Active</Select.Item>
              <Select.Item value="inactive">Inactive</Select.Item>
            </Select.Content>
          </Select>
        </div>
        <div className="w-44">
          <Select size="small" value={activity} onValueChange={(v) => { setActivity(v); setPage(0) }}>
            <Select.Trigger><Select.Value placeholder="Runs" /></Select.Trigger>
            <Select.Content>
              <Select.Item value={ALL}>Any runs</Select.Item>
              <Select.Item value={IN_PROGRESS}>Has runs in progress</Select.Item>
            </Select.Content>
          </Select>
        </div>
        {filtered && (
          <Button size="small" variant="transparent" onClick={() => { setSearch(""); setQ(""); setTrigger(ALL); setStatus(ALL); setActivity(ALL); setPage(0) }}>
            Clear
          </Button>
        )}
        {picked.size > 0 && (
          <>
            <Text size="small" className="text-ui-fg-subtle">{picked.size} selected</Text>
            <Button size="small" variant="secondary" onClick={() => setActive(pickedItems, true)}>Activate</Button>
            <Button size="small" variant="secondary" onClick={() => setActive(pickedItems, false)}>Deactivate</Button>
            <Button size="small" variant="danger" onClick={() => confirmDelete(pickedItems)}>Delete {picked.size}</Button>
          </>
        )}
        {data && <Text size="small" className="ml-auto text-ui-fg-subtle">{count} automation{count === 1 ? "" : "s"}</Text>}
      </div>

      {isError && <div className="px-6 py-4"><Text className="text-ui-fg-error">{(error as Error).message}</Text></div>}

      {!isLoading && !isError && automations.length === 0 && (
        <div className="px-6 py-8">
          <Text className="text-ui-fg-subtle">
            {filtered ? "No automations match these filters." : "No automations yet. Press New automation to create one."}
          </Text>
        </div>
      )}

      {automations.length > 0 && (
        <Table>
          <Table.Header>
            <Table.Row>
              <Table.HeaderCell style={{ width: 32 }}>
                <Checkbox
                  aria-label="Select all automations on this page"
                  checked={allPicked ? true : picked.size ? "indeterminate" : false}
                  onCheckedChange={() => setPicked(allPicked ? new Set() : new Set(automations.map((a) => a.id)))}
                />
              </Table.HeaderCell>
              <Table.HeaderCell>Name</Table.HeaderCell>
              <Table.HeaderCell>Trigger</Table.HeaderCell>
              <Table.HeaderCell>Last run</Table.HeaderCell>
              <Table.HeaderCell>Active</Table.HeaderCell>
              <Table.HeaderCell />
            </Table.Row>
          </Table.Header>
          <Table.Body>
            {automations.map((automation) => {
              const nodes = Math.max(0, (automation.graph?.nodes?.length ?? 1) - 1)
              const stop = (e: React.SyntheticEvent) => e.stopPropagation()
              return (
                <Table.Row key={automation.id} className="cursor-pointer" onClick={() => navigate(`/automations/${automation.id}`)}>
                  <Table.Cell onClick={stop}>
                    <Checkbox aria-label={`Select ${automation.name}`} checked={picked.has(automation.id)} onCheckedChange={() => flip(automation.id)} />
                  </Table.Cell>
                  <Table.Cell>
                    <Text size="small" weight="plus">{automation.name}</Text>
                    <Text size="xsmall" className="text-ui-fg-subtle" style={{ maxWidth: 420, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                      {automation.description ? `${automation.description} · ` : ""}
                      {automation.execution_mode} · {nodes} node{nodes === 1 ? "" : "s"}
                    </Text>
                  </Table.Cell>
                  <Table.Cell><TriggerCell automation={automation} /></Table.Cell>
                  <Table.Cell><LastRunCell automation={automation} /></Table.Cell>
                  <Table.Cell onClick={stop}>
                    <Tooltip content={automation.is_active ? "Active: starts on its triggers" : "Inactive: only runs by hand"}>
                      <span>
                        <Switch
                          size="small"
                          aria-label={`${automation.is_active ? "Deactivate" : "Activate"} ${automation.name}`}
                          checked={automation.is_active}
                          disabled={toggle.isPending && toggle.variables?.id === automation.id}
                          onCheckedChange={(on) => toggle.mutate({ id: automation.id, active: on })}
                        />
                      </span>
                    </Tooltip>
                  </Table.Cell>
                  <Table.Cell onClick={stop}>
                    <div className="flex items-center justify-end gap-x-1">
                      <Tooltip content="Run now">
                        <IconButton
                          size="small"
                          variant="transparent"
                          aria-label={`Run ${automation.name} now`}
                          isLoading={run.isPending && run.variables?.id === automation.id}
                          onClick={() => run.mutate(automation)}
                        >
                          <PlaySolid />
                        </IconButton>
                      </Tooltip>
                      <DropdownMenu>
                        <DropdownMenu.Trigger asChild>
                          <IconButton size="small" variant="transparent" aria-label={`More actions for ${automation.name}`}>
                            <EllipsisHorizontal />
                          </IconButton>
                        </DropdownMenu.Trigger>
                        <DropdownMenu.Content align="end">
                          <DropdownMenu.Item onClick={() => navigate(`/automations/${automation.id}`)}>Open</DropdownMenu.Item>
                          <DropdownMenu.Item onClick={() => navigate(`/automations/runs?automation=${automation.id}`)}>Run history</DropdownMenu.Item>
                          <DropdownMenu.Item onClick={() => duplicate(automation)}>Duplicate</DropdownMenu.Item>
                          <DropdownMenu.Item onClick={() => downloadJson(fileNameFor(automation.name), toFile(automation as any, savedLayout(automation), savedNotes(automation)))}>Export</DropdownMenu.Item>
                          <DropdownMenu.Separator />
                          <DropdownMenu.Item className="text-ui-fg-error" onClick={() => confirmDelete([automation])}>Delete…</DropdownMenu.Item>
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

export const config = defineRouteConfig({
  label: "Automations",
  icon: Bolt,
})

export default withAutomationQueryClient(AutomationsPage)
