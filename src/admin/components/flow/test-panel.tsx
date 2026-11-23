import { Button, Heading, Label, Text, Textarea } from "@medusajs/ui"
import { useRef, useState } from "react"
import { useRunAutomation, useUploadRun, type Automation, type AutomationRun } from "../../lib/api"
import { ErrorAlert } from "./error-alert"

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
  const upload = useUploadRun(automation.id)
  const [files, setFiles] = useState<File[]>([])
  const picker = useRef<HTMLInputElement>(null)
  const receivesFile = (automation.graph?.nodes ?? []).some((node) => ["uploaded_file", "uploaded_files", "uploaded_csv", "uploaded_pdf"].includes(node.type))

  const start = () => {
    let data: unknown
    try {
      data = text.trim() === "" ? {} : JSON.parse(text)
    } catch (error) {
      setParseError((error as Error).message)
      return
    }
    setParseError(null)
    if (files.length) {
      // Only the form's text fields travel with a file; the file itself is $trigger.data.file.
      const fields = data && typeof data === "object" && !Array.isArray(data) ? (data as Record<string, unknown>) : {}
      upload.mutate({ files, fields }, { onSuccess: ({ run: started }) => onStarted(started) })
      return
    }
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

      {receivesFile && (
        <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
          <Label size="small" weight="plus">
            Files to upload
          </Label>
          <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            <input
              ref={picker}
              type="file"
              multiple
              style={{ display: "none" }}
              onChange={(e) => setFiles(Array.from(e.target.files ?? []).slice(0, 10))}
            />
            <Button size="small" variant="secondary" onClick={() => picker.current?.click()}>
              {files.length ? "Choose other files" : "Choose files"}
            </Button>
            {files.length > 0 && (
              <button type="button" className="text-ui-fg-interactive" onClick={() => { setFiles([]); if (picker.current) picker.current.value = "" }}>
                <Text size="small">remove</Text>
              </button>
            )}
          </div>
          {files.map((f) => (
            <Text key={f.name + f.size} size="small">
              {f.name} ({Math.ceil(f.size / 1024)} KB)
            </Text>
          ))}
          <Text size="xsmall" className="text-ui-fg-muted">
            Up to 10 files, 10 MB each and 50 MB together. They are kept in the File Module. The first is <code>$trigger.data.file</code>, all of them are <code>$trigger.data.files</code>; the JSON above is sent as the form's other fields (<code>$trigger.data.fields</code>).
          </Text>
        </div>
      )}

      {parseError && <ErrorAlert>{parseError}</ErrorAlert>}
      {upload.isError && <ErrorAlert>{(upload.error as Error).message}</ErrorAlert>}
      {run.isError && (
        <ErrorAlert>
          {(run.error as Error).message}
        </ErrorAlert>
      )}

      <div>
        <Button size="small" onClick={start} isLoading={run.isPending || upload.isPending}>
          Run
        </Button>
      </div>
    </div>
  )
}
