export const AUTOMATION_MODULE = "automation"

export const RUN_AUTOMATION_WORKFLOW_ID = "run-automation"

export const INVENTORY_SYNC_WORKFLOW_ID = "automation-inventory-sync"

export const PRICE_SYNC_WORKFLOW_ID = "automation-price-sync"

export const PRODUCT_IMPORT_WORKFLOW_ID = "automation-product-import"

/** Durable automations run as `automation-<id>-v<version>` workflows. */
export const DURABLE_WORKFLOW_PREFIX = "automation-"

export type AutomationTriggerType = "manual" | "event" | "webhook" | "cron"

export type AutomationRunStatus = "running" | "waiting" | "success" | "failed" | "canceled"

/**
 * `simple` interprets the graph inside one workflow step. `durable` compiles
 * each version of the graph into its own workflow with one step per node,
 * which adds per-node retries, timeouts, compensation, waits and crash
 * recovery, but requires the graph to be acyclic.
 */
export type AutomationExecutionMode = "simple" | "durable"

/** Per-node settings, honoured in durable mode only. */
export type AutomationNodeOptions = {
  /** Extra attempts after the first failure. */
  max_retries?: number
  /** Seconds between attempts. */
  retry_interval?: number
  retry_backoff?: "fixed" | "exponential"
  /** Seconds before an attempt is failed. */
  timeout_seconds?: number
}

export type AutomationNode = {
  /** Unique within the graph; referenced by connections. */
  id: string
  /** Unique, human readable; referenced from expressions as `$('Name')`. */
  name: string
  /** A registered node type, e.g. `http_request`. */
  type: string
  /** Node settings. String values starting with `=` are expressions. */
  parameters?: Record<string, unknown>
  options?: AutomationNodeOptions
  /**
   * What a failure of this node does. `stop` (the default) fails the run. `continue` carries on from
   * the main output with `{ error: { message, node } }` as the data. `branch` follows the node's
   * extra `error` output with that data instead. Works in both modes; in durable mode it applies
   * once the node's retries are used up.
   */
  on_error?: "stop" | "continue" | "branch"
  /**
   * Fixed sample output. Manual test runs skip this node and pass the sample
   * on instead, so later nodes can be built against stable data. Scheduled,
   * event and webhook runs ignore it.
   */
  pinned?: { output: unknown }
}

export type AutomationConnection = {
  source: string
  target: string
  /** The source node's output to follow. Defaults to `main`. */
  output?: string
}

export type AttachmentPort = {
  id: string
  label: string
  kind: string
  min: number
  max?: number
}

export type AutomationAttachment = {
  /** The sub-node providing a capability. */
  source: string
  /** The node consuming the capability. */
  target: string
  port: string
}

export type AutomationGraph = {
  nodes: AutomationNode[]
  connections: AutomationConnection[]
  attachments?: AutomationAttachment[]
}

/** Who started a run through a Run automation node, and the automations on the way here. */
export type AutomationTriggerParent = {
  automation_id: string
  run_id?: string
  node_id?: string
  /** Ids of the automations that led here, outermost first, ending with the parent. */
  chain: string[]
}

export type AutomationTrigger = {
  /** Which of the automation's triggers started this run. */
  trigger_id?: string
  /** `automation` means another automation started this one with a Run automation node. */
  type: AutomationTriggerType | "automation"
  /** The event name for event triggers. For cron triggers: data is `{ scheduled_for, cron, timezone }`. */
  name?: string
  /** Event payload, webhook body, or manual input. */
  data: unknown
  /** Set when `type` is `automation`. */
  parent?: AutomationTriggerParent
  /** Set when this run retries a failed one from the node that failed. */
  /** Isolated durable iteration context; index is zero based. */
  loop?: { parent_run_id: string; node_id: string; index: number; total: number }
  retry_of?: string
}

export type NodeRun = {
  node_id: string
  node_name: string
  node_type: string
  parent_node_id?: string
  status: "success" | "failed" | "waiting" | "canceled"
  input: unknown
  output?: unknown
  branch?: string
  /** Copied from the run this one retries; the node was not executed again. */
  reused?: boolean
  /** The node was not executed: its pinned sample was used as the output. */
  pinned?: boolean
  /** Set while a waiting node needs a person: the question they are asked. */
  pending?: {
    kind: "approval"; title: string; message?: string
    /** When the reminder is due, and when it was sent (set by the maintenance job). */
    remind_at?: string
    reminded_at?: string
    /** Who to email when the reminder is due, and with which template; the event is raised either way. */
    remind_to?: string[]
    remind_template?: string
    /** Why the email could not be sent, if it could not. */
    reminder_error?: string
  }
  /** Text the node printed (the `log` node), shown in the run log. */
  loop?: { id: string; total: number; completed: number; active_child_id?: string | null }
  /** Live status of a waiting node from its type's `progress` (not stored; added when a run is shown). */
  progress?: string[]
  logs?: string[]
  error?: string
  started_at: string
  finished_at: string
}

export type RunAutomationInput = {
  /** A persisted run reserved before dispatch; internal callers only. */
  run_id?: string
  automation_id: string
  trigger: AutomationTrigger
  /** Retry this failed run from the node that failed, reusing what it already did. */
  resume_from_run_id?: string
}

export type RunAutomationOutput = {
  run_id: string
  status: AutomationRunStatus
  error?: string
}
