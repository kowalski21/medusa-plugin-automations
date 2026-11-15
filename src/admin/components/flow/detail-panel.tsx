import { triggersOf } from "../../../triggers"
import { Badge, Heading, StatusBadge, Switch, Text } from "@medusajs/ui"
import type { NodeRun } from "../../../types"
import type { Automation, AutomationRun, NodeTypeInfo, WorkflowInfo } from "../../lib/api"
import { duration, type NodeState } from "../../lib/run-status"
import { ApprovalForm } from "../approval-form"
import { Countdown } from "./countdown"
import { JsonView } from "./json-view"
import { ErrorAlert } from "./error-alert"
import { LoopProgress } from "./run-log"

const COLOR: Record<NodeState, "green" | "red" | "orange" | "grey"> = {
  idle: "grey",
  success: "green",
  failed: "red",
  waiting: "orange",
  canceled: "grey",
  skipped: "grey",
}

const LABEL: Record<NodeState, string> = {
  idle: "",
  success: "Succeeded",
  failed: "Failed",
  waiting: "Waiting",
  canceled: "Canceled",
  skipped: "Did not run in this run",
}

/** Plain text as it was printed, not as a JSON string. */
function Printed({ text }: { text: string }) {
  return (
    <pre
      style={{
        margin: 0,
        padding: 8,
        borderRadius: 6,
        maxHeight: 220,
        overflow: "auto",
        fontSize: 11,
        lineHeight: "16px",
        background: "var(--bg-subtle, #fafafa)",
        border: "1px solid var(--border-base, #e4e4e7)",
        whiteSpace: "pre-wrap",
        wordBreak: "break-word",
      }}
    >
      {text}
    </pre>
  )
}

const Json = ({ value }: { value: unknown }) => <JsonView value={value} />

/** Expand serialized object/array values in settings without changing ordinary text fields. */
function expandJsonText(value: unknown): unknown {
  if (typeof value === "string") {
    const source = value.trim()
    if (!source.startsWith("{") && !source.startsWith("[")) return value
    try {
      return expandJsonText(JSON.parse(source))
    } catch {
      return value
    }
  }
  if (Array.isArray(value)) return value.map(expandJsonText)
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, expandJsonText(child)]))
  }
  return value
}

function JsonNodeValue({ parameters }: { parameters: Record<string, unknown> }) {
  const source = parameters.json
  if (typeof source !== "string") {
    return <Json value={source ?? {}} />
  }

  try {
    return <Json value={JSON.parse(source)} />
  } catch {
    return <Printed text={source} />
  }
}

const Section = ({ title, children }: { title: string; children: React.ReactNode }) => (
  <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
    <Text size="xsmall" weight="plus" className="text-ui-fg-subtle" style={{ textTransform: "uppercase", letterSpacing: 0.4 }}>
      {title}
    </Text>
    {children}
  </div>
)

type NodeProps = {
  automation: Automation
  nodeId: string
  nodeRun?: NodeRun
  state: NodeState
  nodeInfo: Map<string, NodeTypeInfo>
  workflowInfo: Map<string, WorkflowInfo>
  /** When the run's wait node resumes it, while the run is waiting. */
  waitingUntil?: string | null
  /** The selected run, so a waiting approval can be decided here. */
  runId?: string
}

/** Everything about one node: its settings and, for the selected run, what happened. */
export function NodeDetail({ automation, nodeId, nodeRun, state, nodeInfo, workflowInfo, waitingUntil, runId }: NodeProps) {
  const node = automation.graph.nodes.find((n) => n.id === nodeId)
  if (!node) {
    return null
  }
  const info = nodeInfo.get(node.type)
  const workflow = workflowInfo.get(node.type)
  const took = nodeRun ? duration(nodeRun) : null

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      <div>
        <Heading level="h2">{node.name}</Heading>
        <div style={{ display: "flex", gap: 6, marginTop: 6, flexWrap: "wrap" }}>
          <Badge size="2xsmall">{info?.label ?? workflow?.label ?? node.type}</Badge>
          {workflow?.category && <Badge size="2xsmall" color="blue">{workflow.category}</Badge>}
          {workflow?.can_rollback && <Badge size="2xsmall" color="green">undoable</Badge>}
        </div>
        <Text size="small" className="text-ui-fg-subtle" style={{ marginTop: 6, fontFamily: "'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, monospace" }}>
          {node.type}
        </Text>
        {(workflow?.summary ?? info?.description) && (
          <Text size="small" className="text-ui-fg-subtle" style={{ marginTop: 4 }}>
            {workflow?.summary ?? info?.description}
          </Text>
        )}
      </div>

      {state !== "idle" && (
        <Section title="In the selected run">
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <StatusBadge color={COLOR[state]}>{LABEL[state]}</StatusBadge>
            {took && <Text size="small" className="text-ui-fg-subtle">{took}</Text>}
            {state === "waiting" && waitingUntil && (
              <Text size="small" className="text-ui-fg-subtle"><Countdown until={waitingUntil} /></Text>
            )}
            {nodeRun?.branch && nodeRun.branch !== "main" && (
              <Badge size="2xsmall">took {nodeRun.branch}</Badge>
            )}
          </div>
          {nodeRun?.error && (
            <ErrorAlert>
              {nodeRun.error}
            </ErrorAlert>
          )}
        </Section>
      )}

      {state === "waiting" && nodeRun?.pending?.kind === "approval" && runId && (
        <Section title="Needs a decision">
          <ApprovalForm
            automationId={automation.id}
            runId={runId}
            title={nodeRun.pending.title}
            message={nodeRun.pending.message}
            remindAt={nodeRun.pending.remind_at}
            remindedAt={nodeRun.pending.reminded_at}
            reminderError={nodeRun.pending.reminder_error}
          />
        </Section>
      )}

      {nodeRun?.loop && runId && (
        <Section title="Loop progress">
          <LoopProgress automationId={automation.id} runId={runId} item={nodeRun} defaultOpen />
        </Section>
      )}

      {nodeRun && (
        <>
          {nodeRun.logs?.length ? (
            <Section title="Logged"><Printed text={nodeRun.logs.join("\n")} /></Section>
          ) : null}
          <Section title="Input"><Json value={nodeRun.input} /></Section>
          <Section title="Output"><Json value={nodeRun.output} /></Section>
        </>
      )}

      <Section title={node.type === "json" ? "JSON value" : "Settings"}>
        {node.type === "json"
          ? <JsonNodeValue parameters={node.parameters ?? {}} />
          : <Json value={expandJsonText(node.parameters ?? {})} />}
      </Section>

      {node.options && (
        <Section title="Options">
          <Json value={node.options} />
        </Section>
      )}
    </div>
  )
}

type RunProps = {
  automation: Automation
  run?: AutomationRun
  switching?: boolean
  /** Offered in the Execution section; leave out to hide the button. */
  onSwitchMode?: (mode: "simple" | "durable") => void
}

/** Shown when no node is selected: what the automation is and how the run went. */
export function RunSummary({ automation, run, switching, onSwitchMode }: RunProps) {
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      <div>
        <Heading level="h2">{automation.name}</Heading>
        {automation.description && (
          <Text size="small" className="text-ui-fg-subtle" style={{ marginTop: 4 }}>
            {automation.description}
          </Text>
        )}
      </div>

      <Section title="Trigger">
        {triggersOf(automation).length === 0 ? (
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}><Badge size="2xsmall">manual</Badge></div>
        ) : (
          triggersOf(automation).map((trigger) => (
            <div key={trigger.id} style={{ display: "flex", flexDirection: "column", gap: 2 }}>
              <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                <Badge size="2xsmall">{trigger.type}</Badge>
                {trigger.type === "event" && <Badge size="2xsmall">{trigger.event}</Badge>}
                {trigger.type === "event" && trigger.filter && <Badge size="2xsmall">only when {trigger.filter}</Badge>}
                {trigger.type === "cron" && <Badge size="2xsmall">{trigger.cron} · {trigger.timezone ?? "UTC"}</Badge>}
              </div>
              {trigger.type === "cron" && (
                <Text size="xsmall" className="text-ui-fg-subtle">
                  {trigger.next_run_at
                    ? `Next run ${new Date(trigger.next_run_at).toLocaleString()}`
                    : "Not scheduled: activate it to start the schedule"}
                </Text>
              )}
            </div>
          ))
        )}
      </Section>

      <Section title="Execution">
        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          <Switch
            id="automation-durable"
            checked={automation.execution_mode === "durable"}
            disabled={!onSwitchMode || switching}
            onCheckedChange={(on) => onSwitchMode?.(on ? "durable" : "simple")}
          />
          <label htmlFor="automation-durable" style={{ fontSize: 13, fontWeight: 500 }}>
            Durable {automation.execution_mode === "durable" ? "on" : "off"}
          </label>
        </div>
        <Text size="xsmall" className="text-ui-fg-subtle">
          {automation.execution_mode === "durable"
            ? "Retries, timeouts, waiting and rollback. Going back to simple needs the durable-only nodes (such as Wait) removed first."
            : "Runs in one step. Durable adds retries, timeouts, waiting and rollback."}
        </Text>
      </Section>

      {run ? (
        <>
          <Section title="Selected run">
            <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
              <StatusBadge color={run.status === "success" ? "green" : run.status === "failed" ? "red" : run.status === "canceled" ? "grey" : "orange"}>
                {run.status}
              </StatusBadge>
              <Badge size="2xsmall">{run.execution_mode}{run.version ? ` · v${run.version}` : ""}</Badge>
            </div>
            <Text size="xsmall" className="text-ui-fg-subtle">{new Date(run.created_at).toLocaleString()}</Text>
            {run.trigger?.retry_of && (
              <Text size="xsmall" className="text-ui-fg-subtle">
                Retry of an earlier failed run. Nodes marked reused were not run again.
              </Text>
            )}
            {run.error && (
              run.status === "canceled"
                ? <Text size="small" className="text-ui-fg-subtle" style={{ wordBreak: "break-word" }}>{run.error}</Text>
                : <ErrorAlert>{run.error}</ErrorAlert>
            )}
          </Section>
          <Section title="Trigger data"><Json value={run.trigger?.data} /></Section>
        </>
      ) : (
        <Text size="small" className="text-ui-fg-subtle">
          Choose a run above to see which way it went through the graph.
        </Text>
      )}

      {Object.keys(automation.variables ?? {}).length > 0 && (
        <Section title="Variables"><Json value={automation.variables} /></Section>
      )}

      <Text size="xsmall" className="text-ui-fg-muted">Click a node to see its settings and result.</Text>
    </div>
  )
}
