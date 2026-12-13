import { Button, Label, StatusBadge, Text, Textarea } from "@medusajs/ui"
import { useState } from "react"
import type { AutomationNode, NodeRun } from "../../../types"
import { useRunNode, useRunNodeWithFiles } from "../../lib/api"
import { uploadProblem } from "../../lib/upload-files"
import { ErrorAlert } from "./error-alert"
import { RecordSelect, resources } from "./workflow-mapping"
import { FileChooser } from "./file-chooser"

const MONO = "'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, monospace"
/** The nodes that take files an admin user uploads. */
const TAKES_FILES = ["uploaded_file", "uploaded_files", "uploaded_csv", "uploaded_pdf"]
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
  const child = node.type === "run_automation"
  const workflow = child || node.type === "run_workflow" || node.type.startsWith("workflow:")
  const [sample,setSample] = useState("")
  const [resource,setResource] = useState("")
  const plain = useRunNode(automationId)
  const withFiles = useRunNodeWithFiles(automationId)
  const [files, setFiles] = useState<File[]>([])
  const [usedFiles, setUsedFiles] = useState(false)
  const takesFiles = TAKES_FILES.includes(node.type)
  // whichever way the node was tried last
  const run = usedFiles ? withFiles : plain
  const [editing, setEditing] = useState(false)
  const [text, setText] = useState("")
  const [error, setError] = useState<string | null>(null)

  const result = run.data?.node_run
  const validating = plain.variables?.validate_only
  const trial = (validate_only:boolean) => {
    try {
      const input = sample.trim() ? JSON.parse(sample) : undefined
      if (!validate_only && !window.confirm("Execute this node on the live store? This can change records and send notifications.")) return
      setError(null)
      setUsedFiles(false)
      plain.mutate({nodeId:node.id,type:node.type,parameters:node.parameters,input,validate_only})
    } catch { setError("Enter valid JSON for the test input.") }
  }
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

      {workflow && <>
        <Text size="xsmall">Leave empty to use pinned or previous input. A record or custom JSON replaces $json.</Text>
        <select aria-label="Sample resource" className="bg-ui-bg-field text-xs" value={resource} onChange={e=>{setResource(e.target.value);setSample("")}}>
          <option value="">Previous input or custom JSON</option>
          {Object.keys(resources).map(k=><option key={k} value={k}>{k}</option>)}
        </select>
        {resource && <RecordSelect key={resource} field={resource} onPick={(_,record)=>setSample(pretty(record))}/>}
        <Textarea rows={4} aria-label="Sample JSON" value={sample} onChange={e=>setSample(e.target.value)}/>
        {error && !editing && <ErrorAlert>{error}</ErrorAlert>}
      </>}
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        {workflow && <Button type="button" size="small" disabled={run.isPending} onClick={()=>trial(true)}>Validate only</Button>}
        <Button
          size="small"
          variant="secondary"
          isLoading={run.isPending}
          onClick={() => { if (workflow) return trial(false); setUsedFiles(false); plain.mutate({ nodeId: node.id, type: node.type, parameters: node.parameters }) }}
        >
          {child ? "Execute automation" : workflow ? "Execute workflow" : "Run this node"}
        </Button>
      </div>
      {takesFiles && (
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          <FileChooser
            files={files}
            onChange={setFiles}
            hint="This node gets a file when its run is started with one, from Test run or the upload endpoint. To try it here, choose a file: it is used as if the run had started with it, and removed again afterwards."
          />
          <div>
            <Button
              size="small"
              variant="secondary"
              disabled={!files.length || uploadProblem(files) !== null}
              isLoading={withFiles.isPending}
              onClick={() => { setUsedFiles(true); withFiles.mutate({ nodeId: node.id, type: node.type, parameters: node.parameters, files }) }}
            >
              Run with {files.length > 1 ? "these files" : "this file"}
            </Button>
          </div>
        </div>
      )}

      {run.isError && <ErrorAlert>{(run.error as Error).message}</ErrorAlert>}

      {result && (
        <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <StatusBadge color={result.status === "success" ? "green" : "red"}>{result.status === "success" ? validating ? "Validated only" : "Succeeded" : "Failed"}</StatusBadge>
            <Text size="xsmall" className="text-ui-fg-subtle">{usedFiles ? "used the file you chose" : `used ${SOURCE[run.data!.input_source]}`}</Text>
          </div>
          {result.error && <ErrorAlert>{result.error}</ErrorAlert>}
          {hasOutput && (
            <>
              <pre style={{ margin: 0, padding: 8, maxHeight: 200, overflow: "auto", fontFamily: MONO, fontSize: 11.5, background: "var(--bg-subtle, #fafafa)", borderRadius: 6 }}>
                {pretty(result.output)}
              </pre>
              {!validating && !looksTruncated(result.output) && (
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
            {error && <ErrorAlert>{error}</ErrorAlert>}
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
