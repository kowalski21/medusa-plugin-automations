import type { CredentialType } from "../../credential-definitions"
import { useMutation, useQueries, useQuery, useQueryClient } from "@tanstack/react-query"
import type {
  AutomationExecutionMode,
  AutomationGraph,
  AutomationRunStatus,
  AutomationTrigger,
  NodeRun,
} from "../../types"
import type { TriggerConfig } from "../../triggers"
import type { NotificationChannel } from "../../notification-channels"
import { sdk } from "./sdk"

export type Automation = {
  id: string
  name: string
  description: string | null
  is_active: boolean
  trigger_type: "manual" | "event" | "webhook" | "cron"
  trigger_event: string | null
  trigger_cron: string | null
  trigger_timezone: string | null
  /** Every way it starts; null on a row saved before triggers were a list (read it with `triggersOf`). */
  triggers?: TriggerConfig[] | null
  /** The secret of its webhook URL. */
  webhook_token?: string
  /** Another automation that runs when a run of this one fails. */
  error_automation_id: string | null
  /** When a cron automation fires next; null when it is inactive or not on a schedule. */
  next_run_at: string | null
  execution_mode: AutomationExecutionMode
  version: number
  variables: Record<string, unknown> | null
  /** `layout` holds the positions the editor saved, by node id. */
  metadata: Record<string, unknown> | null
  graph: AutomationGraph
}

export type AutomationRun = {
  automation_id: string
  id: string
  status: AutomationRunStatus
  error: string | null
  execution_mode: AutomationExecutionMode
  version: number | null
  trigger: AutomationTrigger
  node_runs: { items: NodeRun[] }
  /** Set while the run is waiting: when the wait node resumes it. */
  waiting_until: string | null
  created_at: string
  finished_at: string | null
}

import type { OutputsFrom } from "../../nodes/outputs"

export type NodeTypeInfo = {
  attachment_kind?: string | string[] | null
  attachment_ports?: import("../../types").AttachmentPort[]
  type: string
  label: string
  description: string | null
  outputs: string[]
  /** Outputs named by the node's settings (a switch has one per case). */
  outputs_from: OutputsFrom | null
  durable_only: boolean
  /** Needs the simple interpreter. */
  simple_only?: boolean
  /** JSON Schema of the node's settings, when it has one. */
  parameters: JsonSchema | null
}

export type JsonSchema = Record<string, any>

export type QueryEntity = { value: string; label: string; module: string }
export type QueryEntityField = { value: string; type: string }

/** Query Graph entities exposed by the modules loaded in this Medusa app. */
export const useQueryEntities = () =>
  useQuery({
    queryKey: ["automation-query-entities"],
    staleTime: 60_000,
    queryFn: () => sdk.client.fetch<{ entities: QueryEntity[] }>("/admin/automation-query-entities"),
  })

/** Fields from the loaded Query Graph schema for a selected entity alias. */
export const useQueryEntityFields = (entity?: string) =>
  useQuery({
    queryKey: ["automation-query-entities", entity],
    enabled: Boolean(entity),
    staleTime: 60_000,
    queryFn: () => sdk.client.fetch<{ fields: QueryEntityField[] }>("/admin/automation-query-entities", { query: { entity } }),
  })

export type WorkflowOverride = {
  label?: string | null
  description?: string | null
  category?: string | null
  hidden?: boolean
  input?: JsonSchema | null
  output?: JsonSchema | null
  definitions?: Record<string, JsonSchema> | null
}

export type WorkflowDetail = WorkflowInfo & {
  input: JsonSchema | null
  output: JsonSchema | null
  definitions: Record<string, JsonSchema>
  /** What discovery found, before any change. */
  discovered: {
    input: JsonSchema | null
    output: JsonSchema | null
    definitions: Record<string, JsonSchema>
  }
  override: WorkflowOverride | null
}

export type WorkflowInfo = {
  id: string
  node_type: string
  label: string
  category: string | null
  summary: string | null
  preset?: boolean
  defaults?: Record<string, unknown>
  require_approval?: boolean
  restricted?: boolean
  retry_safe?: boolean
  can_rollback: boolean
  typed: boolean
  hidden: boolean
  source: string
  description: string | null
  customized: boolean
  steps: { name: string; compensable: boolean }[]
  required_modules: string[]
  hooks: string[]
}

const isActive = (status?: AutomationRunStatus) =>
  status === "running" || status === "waiting"

export const useAutomation = (id: string) =>
  useQuery({
    queryKey: ["automation", id],
    queryFn: () =>
      sdk.client.fetch<{ automation: Automation }>(`/admin/automations/${id}`),
  })

/** Recent runs, newest first. Polls while the newest run is still going. */
export const useAutomationRuns = (id: string) =>
  useQuery({
    queryKey: ["automation-runs", id],
    queryFn: () =>
      sdk.client.fetch<{ runs: AutomationRun[]; count: number }>(
        `/admin/automations/${id}/runs`,
        { query: { limit: 30 }, cache: "no-store" }
      ),
    refetchInterval: (query) =>
      query.state.data?.runs.some((run) => isActive(run.status)) ? 2000 : false,
  })

export const useNodeTypes = () =>
  useQuery({
    queryKey: ["automation-node-types"],
    staleTime: 5 * 60_000,
    queryFn: () =>
      sdk.client.fetch<{ node_types: NodeTypeInfo[] }>("/admin/automation-nodes"),
  })

/** Every workflow, hidden ones too: an existing automation may use them. */
export const useWorkflowCatalog = () =>
  useQuery({
    queryKey: ["automation-workflows"],
    staleTime: 5 * 60_000,
    queryFn: () =>
      sdk.client.fetch<{ workflows: WorkflowInfo[] }>(
        "/admin/automation-workflows",
        { query: { include_hidden: "true" } }
      ),
  })

export type SavedLayout = Record<string, { x: number; y: number }>

export const savedLayout = (automation: Automation): SavedLayout => {
  const layout = automation.metadata?.layout
  return layout && typeof layout === "object" ? (layout as SavedLayout) : {}
}

/** Saves a graph (when it changed) and where the nodes sit. */
export const useSaveAutomation = (id: string) => {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (input: {
      graph?: AutomationGraph
      /** How the automation starts, when it was changed. */
      triggers?: unknown[]
      layout: SavedLayout
      metadata: Automation["metadata"]
    }) =>
      sdk.client.fetch<{ automation: Automation }>(`/admin/automations/${id}`, {
        method: "POST",
        body: {
          ...(input.graph ? { graph: input.graph } : {}),
          ...(input.triggers ? { triggers: input.triggers } : {}),
          metadata: { ...(input.metadata ?? {}), layout: input.layout },
        },
      }),
    onSuccess: () =>
      Promise.all([
        client.invalidateQueries({ queryKey: ["automation", id] }),
        client.invalidateQueries({ queryKey: ["automation-versions", id] }),
      ]),
  })
}

/** A workflow's input schema, for the settings form of its node. */
export const useWorkflowDetail = (workflowId: string | undefined) =>
  useQuery({
    queryKey: ["automation-workflow", workflowId],
    enabled: Boolean(workflowId),
    staleTime: 60_000,
    queryFn: () =>
      sdk.client.fetch<{ workflow: WorkflowDetail }>(
        `/admin/automation-workflows/${encodeURIComponent(workflowId!)}`
      ),
  })

/** The output schemas of several workflows at once, by workflow id. */
export const useWorkflowOutputs = (workflowIds: string[]) => {
  const results = useQueries({
    queries: workflowIds.map((workflowId) => ({
      queryKey: ["automation-workflow", workflowId],
      staleTime: 60_000,
      queryFn: () =>
        sdk.client.fetch<{ workflow: WorkflowDetail }>(
          `/admin/automation-workflows/${encodeURIComponent(workflowId)}`
        ),
    })),
  })
  const map = new Map<string, { output: JsonSchema | null; definitions: Record<string, JsonSchema> }>()
  results.forEach((result, index) => {
    if (result.data) {
      map.set(workflowIds[index], {
        output: result.data.workflow.output,
        definitions: result.data.workflow.definitions,
      })
    }
  })
  return map
}

/** Runs the saved automation now with the given trigger data. */
export const useRunAutomation = (id: string) => {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (data: unknown) =>
      sdk.client.fetch<{ run: AutomationRun }>(`/admin/automations/${id}/run`, {
        method: "POST",
        body: { data },
      }),
    // the new run is in the list before the caller selects it
    onSuccess: () => client.invalidateQueries({ queryKey: ["automation-runs", id] }),
  })
}

/**
 * The SDK sends every request as JSON and stringifies its body, which turns a FormData into "{}". Clearing the content type lets the
 * browser write the multipart one, with its boundary.
 */
const MULTIPART = { "content-type": null } as unknown as Record<string, string>

/** Starts the saved automation with the files the person chose (up to 10). `fields` are sent as the form's other text fields. */
export const useUploadRun = (id: string) => {
  const client = useQueryClient()
  return useMutation({
    mutationFn: ({ files, fields }: { files: File[]; fields?: Record<string, unknown> }) => {
      const body = new FormData()
      for (const file of files) body.append("file", file)
      for (const [key, value] of Object.entries(fields ?? {})) body.append(key, typeof value === "string" ? value : JSON.stringify(value))
      return sdk.client.fetch<{ run: AutomationRun }>(`/admin/automations/${id}/upload`, { method: "POST", body, headers: MULTIPART })
    },
    onSuccess: () => client.invalidateQueries({ queryKey: ["automation-runs", id] }),
  })
}

export type NodeTryResult = {
  node_run: NodeRun
  input_source: "given" | "pinned" | "last_run" | "none"
  from_run_id?: string
}

/** Runs one node on its own, for real, with the last real (or pinned) input. */
export const useRunNode = (automationId: string) =>
  useMutation({
    mutationFn: (args: { nodeId: string; type: string; parameters?: Record<string, unknown>; input?: unknown; validate_only?: boolean }) =>
      sdk.client.fetch<NodeTryResult>(`/admin/automations/${automationId}/nodes/${args.nodeId}/${args.validate_only ? "validate" : "run"}`, {
        method: "POST",
        body: { type: args.type, parameters: args.parameters, input: args.input, validate_only: args.validate_only },
      }),
  })

/** Runs one node that receives files on its own, with files chosen in the editor. They are removed again afterwards. */
export const useRunNodeWithFiles = (automationId: string) =>
  useMutation({
    mutationFn: (args: { nodeId: string; type: string; parameters?: Record<string, unknown>; files: File[] }) => {
      const body = new FormData()
      for (const file of args.files) body.append("file", file)
      body.append("type", args.type)
      if (args.parameters) body.append("parameters", JSON.stringify(args.parameters))
      return sdk.client.fetch<NodeTryResult>(`/admin/automations/${automationId}/nodes/${args.nodeId}/upload`, { method: "POST", body, headers: MULTIPART })
    },
  })

const refreshCatalog = (client: ReturnType<typeof useQueryClient>, workflowId: string) =>
  Promise.all([
    client.invalidateQueries({ queryKey: ["automation-workflow", workflowId] }),
    client.invalidateQueries({ queryKey: ["automation-workflows"] }),
  ])

/** Changes how a workflow is shown or what its input is. `null` clears a field. */
export const useSaveWorkflowOverride = (workflowId: string) => {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (changes: WorkflowOverride) =>
      sdk.client.fetch<{ workflow: WorkflowDetail }>(
        `/admin/automation-workflows/${encodeURIComponent(workflowId)}`,
        { method: "POST", body: changes }
      ),
    onSuccess: () => refreshCatalog(client, workflowId),
  })
}

/** Goes back to what discovery found. */
export const useResetWorkflowOverride = (workflowId: string) => {
  const client = useQueryClient()
  return useMutation({
    mutationFn: () =>
      sdk.client.fetch<{ workflow: WorkflowDetail }>(
        `/admin/automation-workflows/${encodeURIComponent(workflowId)}`,
        { method: "DELETE" }
      ),
    onSuccess: () => refreshCatalog(client, workflowId),
  })
}

/** Hides or shows a workflow in the palette from the catalog list. */
export const useToggleWorkflowHidden = () => {
  const client = useQueryClient()
  return useMutation({
    mutationFn: ({ id, hidden }: { id: string; hidden: boolean }) =>
      sdk.client.fetch(`/admin/automation-workflows/${encodeURIComponent(id)}`, {
        method: "POST",
        body: { hidden },
      }),
    onSuccess: (_data, { id }) => refreshCatalog(client, id),
  })
}

export type VersionSummary = {
  version: number
  created_at: string
  nodes: number
  connections: number
  diff: {
    added_nodes: string[]
    removed_nodes: string[]
    changed_nodes: string[]
    added_connections: number
    removed_connections: number
  }
  /** What changed from the version before, e.g. "+1 node, 2 changed". */
  summary: string
}

/** The saved versions of an automation, newest first. */
export const useAutomationVersions = (id: string, enabled = true) =>
  useQuery({
    queryKey: ["automation-versions", id],
    enabled,
    queryFn: () =>
      sdk.client.fetch<{ versions: VersionSummary[]; current: number }>(
        `/admin/automations/${id}/versions`
      ),
  })

/** One saved graph. Versions never change, so it is fetched once. */
export const useAutomationVersion = (id: string, version: number | undefined) =>
  useQuery({
    queryKey: ["automation-version", id, version],
    enabled: version !== undefined,
    staleTime: Infinity,
    queryFn: () =>
      sdk.client.fetch<{ version: { version: number; created_at: string; graph: AutomationGraph } }>(
        `/admin/automations/${id}/versions/${version}`
      ),
  })

/** Saves an old graph again; it becomes a new version. */
export const useRestoreVersion = (id: string) => {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (graph: AutomationGraph) =>
      sdk.client.fetch<{ automation: Automation }>(`/admin/automations/${id}`, {
        method: "POST",
        body: { graph },
      }),
    onSuccess: () =>
      Promise.all([
        client.invalidateQueries({ queryKey: ["automation", id] }),
        client.invalidateQueries({ queryKey: ["automation-versions", id] }),
      ]),
  })
}

/** Whether a cron schedule is valid and when it would fire next. */
export const useCronPreview = (cron: string, timezone: string) =>
  useQuery({
    queryKey: ["cron-preview", cron, timezone],
    enabled: Boolean(cron.trim()),
    queryFn: () =>
      sdk.client.fetch<{ valid: boolean; error: string | null; next: string[] }>(
        "/admin/automations/cron-preview",
        { query: { cron: cron.trim(), timezone: timezone.trim() } }
      ),
  })

/** Retries a failed run from the node that failed. Makes a new run. */
export const useRetryRun = (id: string) => {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (runId: string) =>
      sdk.client.fetch<{ run: AutomationRun }>(`/admin/automations/${id}/runs/${runId}/retry`, {
        method: "POST",
        body: {},
      }),
    onSuccess: () => client.invalidateQueries({ queryKey: ["automation-runs", id] }),
  })
}

const refreshRuns = (client: ReturnType<typeof useQueryClient>) => {
  for (const key of ["automation-runs", "automation-runs-all", "automation-run", "automation-approvals", "automations"]) {
    client.invalidateQueries({ queryKey: [key] })
  }
}

/** Stops a run that is running or waiting. Nothing it did is undone. */
export const useCancelRun = () => {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (v: { automationId: string; runId: string }) =>
      sdk.client.fetch<{ run: AutomationRun }>(`/admin/automations/${v.automationId}/runs/${v.runId}/cancel`, { method: "POST", body: {} }),
    onSuccess: () => refreshRuns(client),
  })
}

/** Stops or deletes several runs; runs that do not fit the action are skipped. */
export const useBulkRuns = () => {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (v: { action: "cancel" | "delete"; ids: string[] }) =>
      sdk.client.fetch<{ action: string; done: number; skipped: number }>("/admin/automation-runs/bulk", { method: "POST", body: v }),
    onSuccess: () => refreshRuns(client),
  })
}

/** One run with its node log; used to open a run that is older than the ones the page lists. */
export const useAutomationRun = (id: string, runId: string | undefined) =>
  useQuery({
    queryKey: ["automation-run", id, runId],
    enabled: Boolean(runId),
    staleTime: 0,
    retry: false,
    refetchInterval: (query) => isActive(query.state.data?.run.status) ? 2000 : false,
    queryFn: () => sdk.client.fetch<{ run: AutomationRun }>(`/admin/automations/${id}/runs/${runId}`, { cache: "no-store" }),
  })

export type CapturedCall = { body: unknown; query: Record<string, unknown>; received_at: string }

export type WebhookTestStatus = {
  listening: boolean
  expires_at: string | null
  captured: CapturedCall | null
}

/** What the test webhook URL is doing; checked every 1.5 s while it listens. */
export const useWebhookTest = (automationId: string, enabled: boolean) =>
  useQuery({
    queryKey: ["automation-webhook-test", automationId],
    enabled,
    queryFn: () => sdk.client.fetch<WebhookTestStatus>(`/admin/automations/${automationId}/webhook-test`),
    refetchInterval: (query) => (query.state.data?.listening ? 1500 : false),
  })

/** Starts listening for one test call, or stops listening (and forgets the capture). */
export const useWebhookTestControl = (automationId: string) => {
  const client = useQueryClient()
  const set = (status: WebhookTestStatus) => client.setQueryData(["automation-webhook-test", automationId], status)
  return {
    listen: useMutation({
      mutationFn: () => sdk.client.fetch<WebhookTestStatus>(`/admin/automations/${automationId}/webhook-test`, { method: "POST", body: {} }),
      onSuccess: set,
    }),
    stop: useMutation({
      mutationFn: () => sdk.client.fetch<WebhookTestStatus>(`/admin/automations/${automationId}/webhook-test`, { method: "DELETE" }),
      onSuccess: set,
    }),
  }
}

/** The payload kept as sample trigger data (`metadata.trigger_sample`), if there is one. */
export const triggerSample = (automation: Pick<Automation, "metadata">): { data: unknown; captured_at: string } | null => {
  const sample = automation.metadata?.trigger_sample as { data?: unknown; captured_at?: string } | undefined
  return sample && "data" in sample ? { data: sample.data, captured_at: sample.captured_at ?? "" } : null
}

export const backendOrigin = () => {
  const url = typeof __BACKEND_URL__ === "string" ? __BACKEND_URL__ : ""
  return (url && url !== "/" ? url : window.location.origin).replace(/\/+$/, "")
}

export type ApprovalRow = {
  run_id: string
  automation_id: string
  automation_name: string
  node_id: string
  node_name: string
  title: string
  message: string | null
  input: unknown
  requested_at: string
  expires_at: string | null
  /** When the reminder is due, when it went out, and why the email failed, if it did. */
  remind_at: string | null
  reminded_at: string | null
  reminder_error: string | null
}

/** The approvals runs are waiting on; refreshed every 15 s. */
export const useApprovals = () =>
  useQuery({
    queryKey: ["automation-approvals"],
    refetchInterval: 15_000,
    queryFn: () => sdk.client.fetch<{ approvals: ApprovalRow[] }>("/admin/automation-approvals"),
  })

/** Approves or rejects the approval a run waits on. */
export const useDecideApproval = () => {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (v: { automationId: string; runId: string; decision: "approved" | "rejected"; comment?: string }) =>
      sdk.client.fetch(`/admin/automations/${v.automationId}/runs/${v.runId}/approval`, {
        method: "POST",
        body: { decision: v.decision, comment: v.comment?.trim() || undefined },
      }),
    onSuccess: () => {
      client.invalidateQueries({ queryKey: ["automation-approvals"] })
      client.invalidateQueries({ queryKey: ["automation-runs"] })
      client.invalidateQueries({ queryKey: ["automation-run"] })
    },
  })
}

export type { CredentialType } from "../../credential-definitions"

export type CredentialRow = {
  id: string
  name: string
  type: CredentialType
  description: string | null
  allowed_hosts: string[]
  fields: { name: string; secret: boolean; value?: string }[]
  unreadable?: string
  used_by: { id: string; name: string }[]
  created_at: string
  updated_at: string
}

/** The channels the notification module can send on, each with its providers. */
export const useNotificationChannels = () =>
  useQuery({
    queryKey: ["automation-notification-channels"],
    queryFn: () => sdk.client.fetch<{ channels: NotificationChannel[] }>("/admin/automation-notification-channels"),
    staleTime: 60_000,
  })

/** The stored credentials. Their secrets are never sent to the admin. */
export const useCredentials = () =>
  useQuery({
    queryKey: ["automation-credentials"],
    queryFn: () => sdk.client.fetch<{ credentials: CredentialRow[]; encryption_ready: boolean }>("/admin/automation-credentials"),
  })

export const useSaveCredential = () => {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (v: { id?: string; body: Record<string, unknown> }) =>
      sdk.client.fetch<{ credential: CredentialRow }>(v.id ? `/admin/automation-credentials/${v.id}` : "/admin/automation-credentials", { method: "POST", body: v.body }),
    onSuccess: ({ credential }) => {
      client.setQueryData<{ credentials: CredentialRow[]; encryption_ready: boolean }>(["automation-credentials"], (current) => current && ({
        ...current,
        credentials: [...current.credentials.filter((row) => row.id !== credential.id), credential].sort((a, b) => a.name.localeCompare(b.name)),
      }))
      return client.invalidateQueries({ queryKey: ["automation-credentials"] })
    },
  })
}

export const useCheckCredential = () => useMutation({
  mutationFn: ({ id, bucket }: { id: string; bucket?: string }) =>
    sdk.client.fetch<{ connection: { ok: boolean; message: string } }>(`/admin/automation-credentials/${id}`, {
      method: "POST",
      body: { check_connection: { bucket } },
    }),
})

export const useDeleteCredential = () => {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (v: { id: string; force?: boolean }) =>
      sdk.client.fetch(`/admin/automation-credentials/${v.id}${v.force ? "?force=true" : ""}`, { method: "DELETE" }),
    onSuccess: () => client.invalidateQueries({ queryKey: ["automation-credentials"] }),
  })
}

export type LoopIteration = { id: string; iteration: number; status: AutomationRunStatus; error: string | null; node_runs?: { items: NodeRun[] } }
export const useLoopIterations = (automationId: string, runId: string, loopId: string, enabled: boolean, active: boolean) =>
  useQuery({
    queryKey: ["automation-loop-iterations", runId, loopId],
    enabled,
    staleTime: 0,
    refetchInterval: active ? 2000 : false,
    queryFn: () => sdk.client.fetch<{ iterations: LoopIteration[] }>(`/admin/automations/${automationId}/runs/${runId}/loops/${loopId}/iterations`, { cache: "no-store" }),
  })
