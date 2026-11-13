import { defineRouteConfig } from "@medusajs/admin-sdk"
import { Bolt } from "@medusajs/icons"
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
  toast,
  usePrompt,
} from "@medusajs/ui"
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useEffect, useState } from "react"
import { Link } from "react-router-dom"
import { describeTriggers, triggersOf } from "../../../triggers"
import { CreateAutomation } from "../../components/create-automation"
import { ImportAutomation, TemplatePicker } from "../../components/import-automation"
import { sdk } from "../../lib/sdk"

type Automation = {
  id: string
  name: string
  description: string | null
  is_active: boolean
  trigger_type: "manual" | "event" | "webhook" | "cron"
  trigger_event: string | null
  trigger_cron: string | null
  next_run_at: string | null
  /** Runs executing a step now, and runs parked on a wait node. */
  running_runs: number
  waiting_runs: number
}

type AutomationRun = {
  id: string
  status: "running" | "waiting" | "success" | "failed"
  error: string | null
}

const LIVE_DOT_CSS = `
.automation-live-dot { width: 6px; height: 6px; border-radius: 999px; background: var(--tag-orange-icon, #f59e0b); animation: automation-live 1.4s ease-out infinite; }
@keyframes automation-live { 0% { box-shadow: 0 0 0 0 rgba(245,158,11,.6); } 70% { box-shadow: 0 0 0 6px rgba(245,158,11,0); } 100% { box-shadow: 0 0 0 0 rgba(245,158,11,0); } }
@media (prefers-reduced-motion: reduce) { .automation-live-dot { animation: none; } }
`
const QUERY_KEY = ["automations"]
const PAGE_SIZE = 20
const ALL = "all"
const IN_PROGRESS = "in_progress"

const describeTrigger = (automation: Automation) =>
  triggersOf(automation).length > 1
    ? describeTriggers(automation)
    : automation.trigger_type === "event"
    ? automation.trigger_event ?? "event"
    : automation.trigger_type === "cron"
      ? `cron ${automation.trigger_cron ?? ""}`
      : automation.trigger_type

/** Runs that have not finished: executing now, and parked on a wait. Opens the run. */
const InProgress = ({ automation }: { automation: Automation }) => {
  const { running_runs: running, waiting_runs: waiting } = automation
  if (running + waiting === 0) {
    return <Text size="small" className="text-ui-fg-muted">—</Text>
  }
  return (
    <Link to={`/automations/${automation.id}?run=active`} className="flex flex-col gap-y-1">
      {running > 0 && (
        <StatusBadge color="orange">
          <span className="flex items-center gap-x-1.5">
            <span className="automation-live-dot" />
            {running} running
          </span>
        </StatusBadge>
      )}
      {waiting > 0 && <StatusBadge color="grey">{waiting} waiting</StatusBadge>}
    </Link>
  )
}

const AutomationsPage = () => {
  const queryClient = useQueryClient()

  const [search, setSearch] = useState("")
  const [q, setQ] = useState("")
  const [trigger, setTrigger] = useState(ALL)
  const [status, setStatus] = useState(ALL)
  const [activity, setActivity] = useState(ALL)
  const [page, setPage] = useState(0)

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
    // refreshed while any run is unfinished, so the counts follow it; idle pages do not poll
    refetchInterval: (query) =>
      query.state.data?.automations.some((a) => a.running_runs + a.waiting_runs > 0) ? 3000 : false,
    queryFn: () =>
      sdk.client.fetch<{ automations: Automation[]; count: number }>(
        "/admin/automations",
        {
          query: {
            limit: PAGE_SIZE,
            offset: page * PAGE_SIZE,
            ...(q ? { q } : {}),
            ...(trigger !== ALL ? { trigger_type: trigger } : {}),
            ...(status !== ALL ? { status } : {}),
            ...(activity === IN_PROGRESS ? { in_progress: "true" } : {}),
          },
        }
      ),
  })

  const count = data?.count ?? 0
  const pageCount = Math.max(1, Math.ceil(count / PAGE_SIZE))

  // a page that no longer exists (after the last row was removed) steps back
  useEffect(() => {
    if (data && page > 0 && page >= pageCount) setPage(pageCount - 1)
  }, [data, page, pageCount])

  const toggle = useMutation({
    mutationFn: (automation: Automation) =>
      sdk.client.fetch(`/admin/automations/${automation.id}`, {
        method: "POST",
        body: { is_active: !automation.is_active },
      }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: QUERY_KEY }),
    onError: (mutationError: Error) => toast.error(mutationError.message),
  })

  const prompt = usePrompt()
  const remove = useMutation({
    mutationFn: (automation: Automation) =>
      sdk.client.fetch(`/admin/automations/${automation.id}`, { method: "DELETE" }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: QUERY_KEY })
      toast.success("Automation deleted")
    },
    onError: (mutationError: Error) => toast.error(mutationError.message),
  })

  const confirmDelete = async (automation: Automation) => {
    const confirmed = await prompt({
      title: "Delete automation",
      description: `"${automation.name}" and its run history will be deleted. This cannot be undone.`,
      confirmText: "Delete",
      cancelText: "Cancel",
    })
    if (confirmed) remove.mutate(automation)
  }

  const run = useMutation({
    mutationFn: (automation: Automation) =>
      sdk.client.fetch<{ run: AutomationRun }>(
        `/admin/automations/${automation.id}/run`,
        { method: "POST", body: {} }
      ),
    onSuccess: ({ run: result }) => {
      if (result.status === "success") {
        toast.success("Automation ran successfully")
      } else if (result.status === "failed") {
        toast.error(result.error ?? "Automation failed")
      } else {
        // a durable run is handed back while it is still going (retrying, waiting)
        toast.info(
          result.status === "waiting"
            ? "Automation started and is waiting"
            : "Automation started and is still running; open it to follow the run"
        )
      }
    },
    onError: (mutationError: Error) => toast.error(mutationError.message),
  })

  const automations = data?.automations ?? []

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
            <Button size="small" variant="secondary">Approvals</Button>
          </Link>
          <Link to="/automations/catalog">
            <Button size="small" variant="secondary">Workflow catalog</Button>
          </Link>
          <ImportAutomation />
          <TemplatePicker />
          <CreateAutomation />
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2 px-6 py-3">
        <div className="w-64">
          <Input
            size="small"
            type="search"
            placeholder="Search name or description"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
        <div className="w-40">
          <Select size="small" value={trigger} onValueChange={(v) => { setTrigger(v); setPage(0) }}>
            <Select.Trigger><Select.Value placeholder="Trigger" /></Select.Trigger>
            <Select.Content>
              <Select.Item value={ALL}>Any trigger</Select.Item>
              <Select.Item value="manual">Manual</Select.Item>
              <Select.Item value="event">Event</Select.Item>
              <Select.Item value="webhook">Webhook</Select.Item>
              <Select.Item value="cron">Cron</Select.Item>
            </Select.Content>
          </Select>
        </div>
        <div className="w-40">
          <Select size="small" value={status} onValueChange={(v) => { setStatus(v); setPage(0) }}>
            <Select.Trigger><Select.Value placeholder="Status" /></Select.Trigger>
            <Select.Content>
              <Select.Item value={ALL}>Any status</Select.Item>
              <Select.Item value="active">Active</Select.Item>
              <Select.Item value="inactive">Inactive</Select.Item>
            </Select.Content>
          </Select>
        </div>
        <div className="w-48">
          <Select size="small" value={activity} onValueChange={(v) => { setActivity(v); setPage(0) }}>
            <Select.Trigger><Select.Value placeholder="Runs" /></Select.Trigger>
            <Select.Content>
              <Select.Item value={ALL}>Any runs</Select.Item>
              <Select.Item value={IN_PROGRESS}>Has runs in progress</Select.Item>
            </Select.Content>
          </Select>
        </div>
        {filtered && (
          <Button
            size="small"
            variant="transparent"
            onClick={() => { setSearch(""); setQ(""); setTrigger(ALL); setStatus(ALL); setActivity(ALL); setPage(0) }}
          >
            Clear
          </Button>
        )}
      </div>

      {isError && (
        <div className="px-6 py-4">
          <Text className="text-ui-fg-error">{(error as Error).message}</Text>
        </div>
      )}

      {!isLoading && !isError && automations.length === 0 && (
        <div className="px-6 py-8">
          <Text className="text-ui-fg-subtle">
            {filtered
              ? "No automations match these filters."
              : "No automations yet. Press New automation to create one."}
          </Text>
        </div>
      )}

      {automations.length > 0 && (
        <Table>
          <Table.Header>
            <Table.Row>
              <Table.HeaderCell>Name</Table.HeaderCell>
              <Table.HeaderCell>Trigger</Table.HeaderCell>
              <Table.HeaderCell>Status</Table.HeaderCell>
              <Table.HeaderCell>In progress</Table.HeaderCell>
              <Table.HeaderCell />
            </Table.Row>
          </Table.Header>
          <Table.Body>
            {automations.map((automation) => (
              <Table.Row key={automation.id}>
                <Table.Cell>
                  <Link to={`/automations/${automation.id}`}>
                    <Text size="small" weight="plus" className="hover:underline">
                      {automation.name}
                    </Text>
                  </Link>
                  {automation.description && (
                    <Text size="small" className="text-ui-fg-subtle">
                      {automation.description}
                    </Text>
                  )}
                </Table.Cell>
                <Table.Cell>
                  <Badge size="2xsmall">{describeTrigger(automation)}</Badge>
                </Table.Cell>
                <Table.Cell>
                  <StatusBadge color={automation.is_active ? "green" : "grey"}>
                    {automation.is_active ? "Active" : "Inactive"}
                  </StatusBadge>
                </Table.Cell>
                <Table.Cell>
                  <InProgress automation={automation} />
                </Table.Cell>
                <Table.Cell>
                  <div className="flex justify-end gap-x-2">
                    <Button
                      size="small"
                      variant="secondary"
                      disabled={run.isPending}
                      onClick={() => run.mutate(automation)}
                    >
                      Run now
                    </Button>
                    <Button
                      size="small"
                      variant="secondary"
                      disabled={toggle.isPending}
                      onClick={() => toggle.mutate(automation)}
                    >
                      {automation.is_active ? "Deactivate" : "Activate"}
                    </Button>
                    <Button
                      size="small"
                      variant="danger"
                      disabled={remove.isPending}
                      onClick={() => confirmDelete(automation)}
                    >
                      Delete
                    </Button>
                  </div>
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

export const config = defineRouteConfig({
  label: "Automations",
  icon: Bolt,
})

export default AutomationsPage
