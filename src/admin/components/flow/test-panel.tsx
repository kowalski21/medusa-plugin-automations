import { Button, Heading, Label, Text, Textarea } from "@medusajs/ui"
import { useState } from "react"
import { useRunAutomation, type Automation, type AutomationRun } from "../../lib/api"

type Props = {
  automation: Automation
  /** The newest run, whose trigger data is offered as a starting point. */
  lastRun?: AutomationRun
  /** Trigger data kept from a captured webhook call; offered before the latest run's. */
  sample?: unknown
  onStarted: (run: AutomationRun) => void
}

const pretty = (value: unknown) => JSON.stringify(value ?? {}, null, 2)

/** Runs the saved automation with trigger data typed in here. */
export function TestRunPanel({ automation, lastRun, sample, onStarted }: Props) {
  const [text, setText] = useState(() => pretty(sample ?? lastRun?.trigger?.data))
  const [parseError, setParseError] = useState<string | null>(null)
  const run = useRunAutomation(automation.id)

  const start = () => {
    let data: unknown
    try {
      data = text.trim() === "" ? {} : JSON.parse(text)
    } catch (error) {
      setParseError((error as Error).message)
      return
    }
    setParseError(null)
    run.mutate(data, { onSuccess: ({ run: started }) => onStarted(started) })
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      <Heading level="h2">Test run</Heading>
      <Text size="small" className="text-ui-fg-subtle">
        Runs the saved version (v{automation.version}) now, whatever its trigger and whether or not it is active. Its
        effects are real: workflows and HTTP calls run for real, except nodes with pinned data, which are skipped.
      </Text>

      <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
        <Label size="small" weight="plus">
          Trigger data (JSON)
        </Label>
        <Textarea
          rows={10}
          spellCheck={false}
          value={text}
          style={{ fontFamily: "'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, monospace", fontSize: 12 }}
          onChange={(e) => {
            setText(e.target.value)
            setParseError(null)
          }}
        />
        <Text size="xsmall" className="text-ui-fg-muted">
          This is <code>$trigger.data</code>, and the first node's <code>$json</code>.
          {sample !== undefined ? " Filled in from the sample you captured." : lastRun ? " Filled in from the latest run." : ""}
        </Text>
      </div>

      {parseError && <Text size="small" className="text-ui-fg-error">{parseError}</Text>}
      {run.isError && (
        <Text size="small" className="text-ui-fg-error" style={{ wordBreak: "break-word" }}>
          {(run.error as Error).message}
        </Text>
      )}

      <div>
        <Button size="small" onClick={start} isLoading={run.isPending}>
          Run
        </Button>
      </div>
    </div>
  )
}
