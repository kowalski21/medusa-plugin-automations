import { Button, Label, StatusBadge, Text, Textarea } from "@medusajs/ui"
import { useState } from "react"
import type { AutomationNode, NodeRun } from "../../../types"
import { useRunNode } from "../../lib/api"

const MONO = "'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, monospace"
const pretty = (value: unknown) => JSON.stringify(value ?? null, null, 2)

const SOURCE: Record<string, string> = {
  given: "the input you gave",
  pinned: "the pinned data of the node before it",
  last_run: "the input it had in the last run",
  none: "an empty input: there is no run or pinned data to take one from",
}

type Props = {
  node: AutomationNode
  automationId: string
  /** What this node produced in the selected run, offered for pinning. */
  lastOutput?: NodeRun
  onPin: (pinned: AutomationNode["pinned"]) => void
}

/** Try one node on real data, and pin sample data on it. */
export function NodeData({ node, automationId, lastOutput, onPin }: Props) {
  const run = useRunNode(automationId)
  const [editing, setEditing] = useState(false)
  const [text, setText] = useState("")
  const [error, setError] = useState<string | null>(null)

  const result = run.data?.node_run
  const hasOutput = result?.status === "success" && result.output !== undefined
  const canPinLast = lastOutput?.status === "success" && lastOutput.output !== undefined && !lastOutput.pinned
  const looksTruncated = (v: unknown) => typeof v === "string" && v.startsWith("[truncated:")

  const startEdit = () => {
    setText(pretty(node.pinned?.output ?? {}))
    setError(null)
    setEditing(true)
  }
  const savePin = () => {
    try {
      onPin({ output: JSON.parse(text) })
      setEditing(false)
    } catch (e) {
      setError((e as Error).message)
    }
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      <Label size="small" weight="plus">Test data</Label>

      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        <Button
          size="small"
          variant="secondary"
          isLoading={run.isPending}
          onClick={() => run.mutate({ nodeId: node.id, type: node.type, parameters: node.parameters })}
        >
          Run this node
        </Button>
      </div>
      <Text size="xsmall" className="text-ui-fg-muted">
        Runs this node alone with its current settings, on the input it had in the last run (or the pinned data of the
        node before it). Its effects are real. Nothing is recorded in the run history.
      </Text>

      {run.isError && <Text size="xsmall" className="text-ui-fg-error" style={{ wordBreak: "break-word" }}>{(run.error as Error).message}</Text>}

      {result && (
        <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <StatusBadge color={result.status === "success" ? "green" : "red"}>{result.status === "success" ? "Succeeded" : "Failed"}</StatusBadge>
            <Text size="xsmall" className="text-ui-fg-subtle">used {SOURCE[run.data!.input_source]}</Text>
          </div>
          {result.error && <Text size="xsmall" className="text-ui-fg-error" style={{ wordBreak: "break-word" }}>{result.error}</Text>}
          {hasOutput && (
            <>
              <pre style={{ margin: 0, padding: 8, maxHeight: 200, overflow: "auto", fontFamily: MONO, fontSize: 11.5, background: "var(--bg-subtle, #fafafa)", borderRadius: 6 }}>
                {pretty(result.output)}
              </pre>
              {!looksTruncated(result.output) && (
                <div>
                  <Button size="small" variant="transparent" onClick={() => onPin({ output: result.output })}>Pin this output</Button>
                </div>
              )}
            </>
          )}
        </div>
      )}

      <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
        <Label size="small" weight="plus">Pinned data</Label>
        {editing ? (
          <>
            <Textarea rows={8} spellCheck={false} value={text} style={{ fontFamily: MONO, fontSize: 12 }} onChange={(e) => { setText(e.target.value); setError(null) }} />
            {error && <Text size="xsmall" className="text-ui-fg-error">{error}</Text>}
            <div style={{ display: "flex", gap: 8 }}>
              <Button size="small" onClick={savePin}>Pin</Button>
              <Button size="small" variant="secondary" onClick={() => setEditing(false)}>Cancel</Button>
            </div>
          </>
        ) : node.pinned ? (
          <>
            <pre style={{ margin: 0, padding: 8, maxHeight: 200, overflow: "auto", fontFamily: MONO, fontSize: 11.5, background: "var(--bg-subtle, #fafafa)", borderRadius: 6 }}>
              {pretty(node.pinned.output)}
            </pre>
            <div style={{ display: "flex", gap: 8 }}>
              <Button size="small" variant="secondary" onClick={startEdit}>Edit</Button>
              <Button size="small" variant="secondary" onClick={() => onPin(undefined)}>Unpin</Button>
            </div>
          </>
        ) : (
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            {canPinLast && <Button size="small" variant="secondary" onClick={() => onPin({ output: lastOutput!.output })}>Pin last output</Button>}
            <Button size="small" variant="secondary" onClick={startEdit}>Write sample</Button>
          </div>
        )}
        <Text size="xsmall" className="text-ui-fg-muted">
          {node.pinned
            ? "Test runs skip this node and pass this sample on, and editor suggestions use it. Scheduled, event and webhook runs still run the node for real."
            : "Pin a sample so test runs skip this node and later nodes are built against fixed data."}
        </Text>
      </div>
    </div>
  )
}
