import { useState } from "react"
import { useLoopIterations } from "../../lib/api"
import type { NodeRun } from "../../../types"
import { Link } from "react-router-dom"
import { StatusBadge, Text } from "@medusajs/ui"
import type { AutomationRun } from "../../lib/api"
import { duration } from "../../lib/run-status"
import { ChildOutput, backgroundRun } from "./child-output"
import { ChildHistory } from "./child-panel"
import { Countdown } from "./countdown"
import { ErrorAlert } from "./error-alert"

const COLOR = { success: "green", failed: "red", waiting: "orange", canceled: "grey" } as const

const preview = (value: unknown, max = 90) => {
  if (value === undefined) return ""
  const text = typeof value === "string" ? value : JSON.stringify(value)
  return text.length > max ? `${text.slice(0, max - 1)}…` : text
}

function rowPreview(item: NodeRun) {
  if (item.error) return item.error
  if (item.node_type === "run_automation" && item.status === "success") {
    return backgroundRun(item) ? "Started in background" : preview(item.output)
  }
  if (item.logs?.length) return "logged ↓"
  return (item.branch && item.branch !== "main" ? `→ ${item.branch}  ` : "") + preview(item.output)
}

type Props = {
  run: AutomationRun
  selectedId: string | null
  onSelect: (nodeId: string) => void
}

export function LoopProgress({ automationId, runId, item, defaultOpen = false }: { automationId: string; runId: string; item: NodeRun; defaultOpen?: boolean }) {
  const [open, setOpen] = useState(defaultOpen)
  const progress = item.loop!
  const { data, isPending, isError } = useLoopIterations(automationId, runId, progress.id, true, item.status === "waiting")
  const iterations = data?.iterations ?? []
  const completed = iterations.filter((iteration) => iteration.status === "success").length
  const current = iterations.find((iteration) => iteration.status === "running" || iteration.status === "waiting")
  return (
    <details onToggle={(event) => setOpen(event.currentTarget.open)} style={{ padding: "4px 24px 8px 60px", fontSize: 12 }}>
      <summary style={{ cursor: "pointer" }}>
        {completed} of {progress.total} iterations complete
        {current ? ` · Iteration ${current.iteration + 1} in progress` : ""}
        {isPending ? " · Updating…" : ""}
      </summary>
      <div style={{ maxHeight: 160, overflowY: "auto", padding: "4px 0" }}>
        {isPending && iterations.length === 0 && "Loading iterations…"}
        {isError && "Could not load iteration history."}
        {iterations.map((iteration) => {
          const steps = iteration.node_runs?.items ?? []
          const succeeded = steps.filter((step) => step.status === "success").length
          return (
          <div key={iteration.id} style={{ padding: "3px 0 6px" }}>
            <div>
              <Link className="text-ui-fg-interactive" to={`/automations/${automationId}?run=${iteration.id}`}>Iteration {iteration.iteration + 1}</Link>
              {` · ${iteration.status}`}
              {steps.length > 0 ? ` · ${succeeded}/${steps.length} steps succeeded` : " · Starting steps…"}
              {iteration.error ? ` · ${iteration.error}` : ""}
            </div>
            {open && steps.length > 0 && (
              <div style={{ paddingLeft: 12, color: "var(--fg-subtle, #71717a)" }}>
                {steps.map((step, index) => <div key={`${step.node_id}:${index}`}>{step.node_name} · {step.status}</div>)}
              </div>
            )}
          </div>
          )
        })}
      </div>
    </details>
  )
}

/** One line per node that ran, in the order they ran. */
export function RunLog({ run, selectedId, onSelect }: Props) {
  const items = run.node_runs?.items ?? []
  const total = run.finished_at ? duration({ started_at: run.created_at, finished_at: run.finished_at }) : null

  return (
    <div style={{ display: "flex", flexDirection: "column" }}>
      <div style={{ display: "flex", alignItems: "center", gap: 8, padding: "10px 24px", flexWrap: "wrap" }}>
        <Text size="small" weight="plus">Run log</Text>
        <StatusBadge color={run.status === "success" ? "green" : run.status === "failed" ? "red" : run.status === "canceled" ? "grey" : "orange"}>
          {run.status}
        </StatusBadge>
        <Text size="xsmall" className="text-ui-fg-subtle">
          {new Date(run.created_at).toLocaleString()}
          {total ? ` · ${total}` : ""}
          {` · ${run.trigger?.type ?? "manual"}`}
        </Text>
        {run.status === "waiting" && run.waiting_until && (
          <Text size="xsmall" className="text-ui-fg-subtle">
            · <Countdown until={run.waiting_until} />
          </Text>
        )}
      </div>

      {run.trigger?.parent?.run_id && !run.trigger.parent.run_id.startsWith("single_") && <Link className="px-6 text-xs text-ui-fg-interactive" to={`/automations/${run.trigger.parent.automation_id}?run=${run.trigger.parent.run_id}`}>Open parent run ↗</Link>}
      {items.some(item=>item.node_type==="run_automation") && <ChildHistory id={run.automation_id} run={run.id} active={run.status==="running"||run.status==="waiting"}/>}
      {run.trigger?.loop && (
        <Text size="small" style={{ padding: "0 24px 8px" }}>
          Iteration {run.trigger.loop.index + 1} of {run.trigger.loop.total}{" · "}
          <Link className="text-ui-fg-interactive" to={`/automations/${run.automation_id}?run=${run.trigger.loop.parent_run_id}`}>Parent run</Link>
        </Text>
      )}

      {run.error && (
        <div style={{ padding: "0 24px 8px" }}>
          {run.status === "canceled" ? <Text size="small" className="text-ui-fg-subtle">{run.error}</Text> : <ErrorAlert>{run.error}</ErrorAlert>}
        </div>
      )}

      {items.length === 0 ? (
        <Text size="small" className="text-ui-fg-subtle" style={{ padding: "0 24px 12px" }}>
          {run.status === "running" ? "Starting…" : "No node ran."}
        </Text>
      ) : (
        <div style={{ maxHeight: items.some(item => item.node_type === "run_automation") ? "42vh" : 220, overflowY: "auto" }}>
          {items.map((item, index) => (
            <div key={`${run.id}:${item.node_id}:${index}`}>
            <div
              role="button"
              tabIndex={0}
              onClick={() => onSelect(item.node_id)}
              onKeyDown={(e) => e.key === "Enter" && onSelect(item.node_id)}
              style={{
                display: "grid",
                gridTemplateColumns: "28px 180px 90px 70px 1fr",
                alignItems: "center",
                gap: 8,
                padding: "6px 24px",
                cursor: "pointer",
                fontSize: 12,
                borderTop: "1px solid var(--border-base, #e4e4e7)",
                background: item.node_id === selectedId ? "var(--bg-base-pressed, #f4f4f5)" : undefined,
              }}
            >
              <span style={{ color: "var(--fg-muted, #a1a1aa)" }}>{index + 1}</span>
              <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                {item.node_name}
                {item.reused && (
                  <span title="Copied from the run this one retries; not run again" style={{ marginLeft: 6, fontSize: 10, color: "var(--fg-muted, #a1a1aa)", border: "1px solid var(--border-base, #e4e4e7)", borderRadius: 4, padding: "0 4px" }}>
                    reused
                  </span>
                )}
              </span>
              <StatusBadge color={COLOR[item.status]}>{item.status}</StatusBadge>
              <span style={{ color: "var(--fg-subtle, #71717a)" }}>{duration(item) ?? ""}</span>
              <span
                style={{
                  fontFamily: "'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, monospace",
                  fontSize: 11,
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap",
                  color: item.error ? "var(--fg-error, #dc2626)" : "var(--fg-subtle, #71717a)",
                }}
                title={item.error ?? preview(item.output, 400)}
              >
                {rowPreview(item)}
              </span>
            </div>
            {item.node_type === "run_automation" && item.status === "success" && (
              <div style={{ padding: "2px 24px 4px 60px" }}>
                <ChildOutput value={item.output} {...backgroundRun(item)} />
              </div>
            )}
            {item.loop && <LoopProgress automationId={run.automation_id} runId={run.id} item={item} />}
            {item.logs?.length ? (
              <pre
                style={{
                  margin: 0,
                  padding: "6px 24px 8px 60px",
                  maxHeight: 160,
                  overflow: "auto",
                  fontSize: 11,
                  lineHeight: "16px",
                  whiteSpace: "pre-wrap",
                  wordBreak: "break-word",
                  background: "var(--bg-subtle, #fafafa)",
                  color: "var(--fg-base, #18181b)",
                }}
              >
                {item.logs.join("\n")}
              </pre>
            ) : null}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
