import { useState } from "react"
import { useAutomationRun } from "../../lib/api"
import type { NodeRun } from "../../../types"
import { JsonView } from "./json-view"

export function childResult(items: NodeRun[]) {
  const successful = items.filter(item => item.status === "success")
  return (successful.find(item => item.node_type === "return_data") ?? successful.at(-1))?.output
}

/** Use only public, redacted run data. Load individual runs on demand. */
function RecordedResult({ automationId, runId }: { automationId: string; runId: string }) {
  const query = useAutomationRun(automationId, runId)
  const run = query.data?.run
  if (query.isError) return <div>Could not load child output.</div>
  if (!run) return <div>Loading child output…</div>
  if (run.status !== "success") {
    return <div>{run.error || (run.status === "canceled" ? "Child run canceled." : "Waiting for the child to finish…")}</div>
  }
  return <Output value={childResult(run.node_runs?.items ?? [])} />
}

function Output({ value }: { value: unknown }) {
  if (value === undefined) return <div>No output recorded.</div>
  if (typeof value === "string" && value.startsWith("[truncated:")) {
    return <div>Output exceeded the run log limit. {value}</div>
  }
  return <JsonView value={value} maxHeight={240} />
}

export function ChildOutput({ value, automationId, runId }: {
  value?: unknown
  automationId?: string
  runId?: string
}) {
  const [open, setOpen] = useState(false)
  return (
    <details onToggle={event => setOpen(event.currentTarget.open)} className="min-w-0 text-xs">
      <summary className="cursor-pointer py-1 font-medium text-ui-fg-interactive">Child output</summary>
      {open && (automationId && runId
        ? <RecordedResult automationId={automationId} runId={runId} />
        : <Output value={value} />)}
    </details>
  )
}

export function backgroundRun(item: NodeRun) {
  const value = item.output as { started?: boolean; automation_id?: string; run_id?: string } | null
  if (value?.started === true && typeof value.automation_id === "string" && typeof value.run_id === "string"
    && item.logs?.some(line => line.endsWith("without waiting"))) {
    return { automationId: value.automation_id, runId: value.run_id }
  }
}
