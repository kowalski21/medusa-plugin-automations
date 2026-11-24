import { Button, Input, Label, Select, Text, Textarea } from "@medusajs/ui"
import { useMemo, useState } from "react"
import type { AutomationGraph, AutomationNode, AutomationTrigger, NodeRun } from "../../../types"
import { useWorkflowDetail, useWorkflowOutputs, type JsonSchema, type NodeTypeInfo } from "../../lib/api"
import { buildScope } from "../../lib/expression-scope"
import { ExpressionScopeContext } from "./expression-input"
import { AutomationPicker } from "./automation-picker"
import { NodeData } from "./node-data"
import { ErrorAlert } from "./error-alert"
import { SchemaForm } from "./schema-form"
import { SchemaOutline } from "./schema-outline"
import { WorkflowPicker } from "./workflow-picker"

type Props = {
  node: AutomationNode
  /** The graph being edited, to find what flows into this node. */
  graph: AutomationGraph
  /** The selected run, for real values in suggestions and previews. */
  run?: { trigger: AutomationTrigger; node_runs?: { items: NodeRun[] } }
  variables?: Record<string, unknown> | null
  nodeInfo: Map<string, NodeTypeInfo>
  durable: boolean
  problems?: string[]
  /** The automation being edited, so it is left out of the Run automation list. */
  automationId?: string
  /** Offered next to a "needs execution_mode simple" problem. */
  onSwitchSimple?: () => void
  /** Offered next to a "needs execution_mode durable" problem. */
  onSwitchDurable?: () => void
  switching?: boolean
  onChange: (patch: Partial<Omit<AutomationNode, "id">>) => void
  onAddAttachment?: (port: string, child: NodeTypeInfo) => void
  onDelete?: () => void
  /** Shown in the Trigger node's panel: how the automation starts. */
  triggerPanel?: React.ReactNode
}

const OPTIONS = [
  { key: "max_retries", label: "Retries", hint: "0 to 10", min: 0, max: 10 },
  { key: "retry_interval", label: "Retry interval (s)", hint: "1 to 3600", min: 1, max: 3600 },
  { key: "timeout_seconds", label: "Timeout (s)", hint: "1 to 3600", min: 1, max: 3600 },
] as const

function JsonSettings({ node, onChange }: Pick<Props, "node" | "onChange">) {
  const [text, setText] = useState(() => JSON.stringify(node.parameters ?? {}, null, 2))
  const [error, setError] = useState<string | null>(null)
  return (
    <>
      <Textarea
        rows={12}
        value={text}
        spellCheck={false}
        style={{ fontFamily: "'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, monospace", fontSize: 12 }}
        onChange={(e) => {
          setText(e.target.value)
          try {
            const parsed = JSON.parse(e.target.value || "{}")
            if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
              throw new Error("Settings must be an object")
            }
            setError(null)
            onChange({ parameters: parsed })
          } catch (err) {
            setError((err as Error).message)
          }
        }}
      />
      {error && <Text size="xsmall" className="text-ui-fg-error">{error}</Text>}
    </>
  )
}

function jsonValueSummary(value: unknown): string {
  if (Array.isArray(value)) return `Array · ${value.length} item${value.length === 1 ? "" : "s"}`
  if (value === null) return "Null"
  if (typeof value === "object") {
    const count = Object.keys(value).length
    return `Object · ${count} key${count === 1 ? "" : "s"}`
  }
  return `${typeof value} value`
}

function JsonNodeSettings({ node, run, onChange }: Pick<Props, "node" | "run" | "onChange">) {
  const [text, setText] = useState(() =>
    typeof node.parameters?.json === "string" ? node.parameters.json : "{}"
  )
  let value: unknown
  let error: string | null = null
  try {
    value = JSON.parse(text)
  } catch (cause) {
    error = (cause as Error).message
  }

  const lastOutput = run?.node_runs?.items.filter((item) => item.node_id === node.id).pop()
  const hasRunOutput = lastOutput?.status === "success" && lastOutput.output !== undefined
  const preview = hasRunOutput ? lastOutput.output : value
  const previewText = error ? "" : JSON.stringify(preview, null, 2)

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
        <Label size="small" weight="plus">JSON value</Label>
        <Text size="xsmall" className={error ? "text-ui-fg-error" : "text-ui-fg-subtle"}>
          {error ? "Invalid JSON" : `✓ Valid JSON · ${jsonValueSummary(value)}`}
        </Text>
      </div>
      <Textarea
        rows={12}
        value={text}
        spellCheck={false}
        aria-label="JSON value"
        aria-invalid={Boolean(error)}
        style={{ fontFamily: "'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, monospace", fontSize: 12 }}
        onChange={(event) => {
          const next = event.target.value
          setText(next)
          onChange({ parameters: { ...(node.parameters ?? {}), json: next } })
        }}
      />
      {error ? (
        <Text size="xsmall" className="text-ui-fg-error" role="alert">{error}</Text>
      ) : (
        <Text size="xsmall" className="text-ui-fg-muted">
          Any JSON value is allowed: object, array, string, number, boolean, or null. Use expressions in string values.
        </Text>
      )}
      <div style={{ display: "flex", flexDirection: "column", gap: 6, borderTop: "1px solid var(--border-base, #e4e4e7)", paddingTop: 10 }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
          <Label size="small" weight="plus">Output preview</Label>
          <Text size="xsmall" className="text-ui-fg-subtle">JSON</Text>
        </div>
        {!error && (
          <pre style={{ margin: 0, padding: 8, maxHeight: 200, overflow: "auto", fontFamily: "'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, monospace", fontSize: 11.5, background: "var(--bg-subtle, #fafafa)", borderRadius: 6 }}>
            {previewText}
          </pre>
        )}
        {!error && !hasRunOutput && (
          <Text size="xsmall" className="text-ui-fg-muted">Expressions resolve when the automation runs.</Text>
        )}
      </div>
    </div>
  )
}

const Tab = ({ active, onClick, children }: { active: boolean; onClick: () => void; children: string }) => (
  <button
    type="button"
    onClick={onClick}
    style={{
      cursor: "pointer",
      padding: "2px 8px",
      borderRadius: 4,
      border: "1px solid var(--border-base, #e4e4e7)",
      fontSize: 12,
      background: active ? "var(--bg-subtle-pressed, #e4e4e7)" : "var(--bg-base, #fff)",
      color: "var(--fg-base, #18181b)",
    }}
  >
    {children}
  </button>
)

/** Edits a node: its name, its settings as a form (or JSON), and its retry options. */
export function NodeEditor({ node, graph, run, variables, nodeInfo, durable, problems, automationId, onSwitchDurable, onSwitchSimple, switching, onChange, onAddAttachment, onDelete, triggerPanel }: Props) {
  const [mode, setMode] = useState<"form" | "json">("form")

  const workflowId = node.type.startsWith("workflow:") ? node.type.slice("workflow:".length) : undefined
  const workflow = useWorkflowDetail(workflowId)

  // the generic "Run workflow" node picks its workflow from a list, then shows that workflow's input
  const isRunWorkflow = node.type === "run_workflow"
  const chosenId = isRunWorkflow && typeof node.parameters?.workflow_id === "string" ? (node.parameters.workflow_id as string) : undefined
  const chosen = useWorkflowDetail(chosenId)
  const chosenInput = (node.parameters as Record<string, unknown> | undefined)?.input
  const inputIsObject = chosenInput === undefined || (typeof chosenInput === "object" && chosenInput !== null && !Array.isArray(chosenInput))

  const isRunAutomation = node.type === "run_automation"
  const typeInfo = nodeInfo.get(node.type)
  const isAttachment = Boolean(typeInfo?.attachment_kind)
  const isNewInventory = node.type === "inventory_sync" && node.parameters?.source === undefined && node.parameters?.mapping === undefined
  const ports = node.type === "inventory_sync" && !isNewInventory ? [] : typeInfo?.attachment_ports ?? []
  const isJsonNode = node.type === "json"
  const isCodeNode = node.type === "code"
  const childId = isRunAutomation && typeof node.parameters?.automation_id === "string" ? (node.parameters.automation_id as string) : undefined

  let schema: JsonSchema | null = null
  let definitions: Record<string, JsonSchema> = {}
  let note: string | null = null

  if (workflowId) {
    schema = workflow.data?.workflow.input ?? null
    definitions = workflow.data?.workflow.definitions ?? {}
    if (workflow.isLoading) note = "Loading the workflow's input…"
    else if (!schema) note = "This workflow has no known input type; edit its settings as JSON."
  } else {
    schema = typeInfo?.parameters ?? null
    if (schema && node.type === "inventory_sync") {
      const { source, mapping, validation, credential, allow_create, ...properties } = schema.properties
      schema = { ...schema, properties: isNewInventory
        ? { ...properties, allow_create }
        : { ...properties, source, mapping, validation, credential } }
    }
    if (!schema && node.type !== "trigger") note = "This node has no settings schema; edit its settings as JSON."
  }

  const workflowIds = useMemo(
    () => [
      ...new Set(
        graph.nodes.flatMap((n) =>
          n.type.startsWith("workflow:")
            ? [n.type.slice("workflow:".length)]
            : n.type === "run_workflow" && typeof n.parameters?.workflow_id === "string"
              ? [n.parameters.workflow_id as string]
              : []
        )
      ),
    ],
    [graph.nodes]
  )
  const workflowOutputs = useWorkflowOutputs(workflowIds)
  const scope = useMemo(
    () => buildScope({ graph, nodeId: node.id, run, workflowOutputs, variables }),
    [graph, node.id, run, workflowOutputs, variables]
  )

  const showForm = mode === "form" && schema
  const options = (node.options ?? {}) as Record<string, number | undefined>

  const setOption = (key: string, raw: string) => {
    const next = { ...options }
    if (raw === "") delete next[key]
    else next[key] = Number(raw)
    onChange({ options: Object.keys(next).length ? next : undefined })
  }

  return (
    <ExpressionScopeContext.Provider value={scope}>
    <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
        <Label size="small" weight="plus">Name</Label>
        <Input size="small" value={node.name} onChange={(e) => onChange({ name: e.target.value })} />
      </div>

      <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
        <Label size="small" weight="plus">Type</Label>
        <Text size="small" className="text-ui-fg-subtle" style={{ fontFamily: "'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, monospace" }}>{node.type}</Text>
      </div>

      {node.type === "trigger" && triggerPanel}

      {ports.map((port) => {
        const attached = graph.attachments?.filter((wire) => wire.target === node.id && wire.port === port.id) ?? []
        const choices = [...nodeInfo.values()].filter((entry) => [entry.attachment_kind ?? []].flat().includes(port.kind))
        const full = port.max !== undefined && attached.length >= port.max
        return (
          <div key={port.id} style={{ display: "flex", flexDirection: "column", gap: 4 }}>
            <Label size="small" weight="plus">{port.label}{port.min > 0 ? " *" : ""}</Label>
            {attached.map(({ source }) => <Text key={source} size="small" className="text-ui-fg-subtle">{graph.nodes.find((child) => child.id === source)?.name}</Text>)}
            {onAddAttachment && !full && choices.length > 0 && (
              <Select size="small" value="" onValueChange={(value) => {
                const choice = choices.find((entry) => entry.type === value)
                if (choice) onAddAttachment(port.id, choice)
              }}>
                <Select.Trigger aria-label={`Add attachment to ${port.label}`}><Select.Value placeholder={`+ Add ${port.label.toLowerCase()}`} /></Select.Trigger>
                <Select.Content>{choices.map((entry) => <Select.Item key={entry.type} value={entry.type}>{entry.label}</Select.Item>)}</Select.Content>
              </Select>
            )}
          </div>
        )
      })}

      {node.type !== "trigger" && (
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
            <Label size="small" weight="plus">Settings</Label>
            {!isJsonNode && (
              <div style={{ display: "flex", gap: 4 }}>
                <Tab active={Boolean(showForm)} onClick={() => setMode("form")}>Form</Tab>
                <Tab active={!showForm} onClick={() => setMode("json")}>JSON</Tab>
              </div>
            )}
          </div>

          {isJsonNode ? (
            <JsonNodeSettings key={node.id} node={node} run={run} onChange={onChange} />
          ) : isCodeNode ? (
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              <Label size="small" weight="plus">Mode</Label>
              <select
                aria-label="Code execution mode"
                value={node.parameters?.mode === "run_each" ? "run_each" : "run_once"}
                onChange={(e) => onChange({ parameters: { ...(node.parameters ?? {}), mode: e.target.value } })}
                style={{ padding: "6px 8px", borderRadius: 6, border: "1px solid var(--border-base, #e4e4e7)", background: "var(--bg-field, #fff)", color: "inherit", fontSize: 13 }}
              >
                <option value="run_once">Run once with all items</option>
                <option value="run_each">Run once for each item</option>
              </select>
              <Label size="small" weight="plus">JavaScript</Label>
              <Textarea
                aria-label="JavaScript code"
                rows={14}
                spellCheck={false}
                value={typeof node.parameters?.code === "string" ? node.parameters.code : "return input;"}
                onChange={(e) => onChange({ parameters: { ...(node.parameters ?? {}), code: e.target.value } })}
                style={{ fontFamily: "'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, monospace", fontSize: 12 }}
              />
              <Text size="xsmall" className="text-ui-fg-muted">
                Use <code>input</code> for the current value and <code>items</code> for the full input array. Return JSON-serialisable data. Runs in an isolated runtime with a 1 second limit.
              </Text>
            </div>
          ) : isRunWorkflow && mode === "form" ? (
            <>
              <WorkflowPicker
                value={chosenId}
                onChange={(id) =>
                  // a different workflow has different fields, so its input starts empty
                  onChange({ parameters: { ...(node.parameters ?? {}), workflow_id: id, input: id === chosenId ? chosenInput : undefined } })
                }
              />
              {chosenId && chosen.isLoading && <Text size="xsmall" className="text-ui-fg-subtle">Loading the workflow…</Text>}
              {chosenId && chosen.data && (
                <>
                  {chosen.data.workflow.summary && (
                    <Text size="xsmall" className="text-ui-fg-subtle">{chosen.data.workflow.summary}</Text>
                  )}
                  <Label size="small" weight="plus">Input</Label>
                  {chosen.data.workflow.input && inputIsObject ? (
                    <SchemaForm
                      key={`${node.id}:${chosenId}`}
                      schema={chosen.data.workflow.input}
                      definitions={chosen.data.workflow.definitions}
                      value={(chosenInput as Record<string, unknown> | undefined) ?? {}}
                      onChange={(input) => onChange({ parameters: { ...(node.parameters ?? {}), input } })}
                    />
                  ) : (
                    <Text size="xsmall" className="text-ui-fg-subtle">
                      {inputIsObject ? "This workflow has no known input type." : "The input is an expression."} Edit it as JSON.
                    </Text>
                  )}
                  <Label size="small" weight="plus">Output</Label>
                  <SchemaOutline schema={chosen.data.workflow.output} definitions={chosen.data.workflow.definitions} />
                </>
              )}
            </>
          ) : isRunAutomation && showForm ? (
            <>
              <AutomationPicker
                value={childId}
                excludeId={automationId}
                onChange={(id) => onChange({ parameters: { ...(node.parameters ?? {}), automation_id: id } })}
              />
              <SchemaForm
                key={node.id}
                // the automation itself is chosen above
                schema={{ ...schema!, properties: Object.fromEntries(Object.entries((schema!.properties ?? {}) as Record<string, JsonSchema>).filter(([k]) => k !== "automation_id")), required: [] }}
                definitions={definitions}
                value={Object.fromEntries(Object.entries(node.parameters ?? {}).filter(([k]) => k !== "automation_id"))}
                onChange={(rest) => onChange({ parameters: { ...(childId ? { automation_id: childId } : {}), ...rest } })}
              />
            </>
          ) : showForm && !isRunWorkflow ? (
            <SchemaForm
              // a new node or a loaded schema starts the form fresh
              key={`${node.id}:${workflowId ?? ""}`}
              schema={schema!}
              definitions={definitions}
              value={node.parameters ?? {}}
              onChange={(parameters) => onChange({ parameters })}
            />
          ) : (
            <>
              {note && mode === "form" && <Text size="xsmall" className="text-ui-fg-subtle">{note}</Text>}
              <JsonSettings key={`${node.id}:${mode}`} node={node} onChange={onChange} />
            </>
          )}

          <Text size="xsmall" className="text-ui-fg-muted">
            <i>fx</i> turns a value into an expression. Type <code>{"{{ "}</code> and use the suggestions;
            Ctrl+Space opens them. <code>$json</code> is {isAttachment ? "the input supplied by the cluster root" : "the previous node’s output"}.
          </Text>
        </div>
      )}

      {!isAttachment && node.type !== "trigger" && automationId && !nodeInfo.get(node.type)?.durable_only && (nodeInfo.get(node.type)?.outputs?.length ?? 1) <= 1 && !nodeInfo.get(node.type)?.outputs_from && (
        <NodeData
          node={node}
          automationId={automationId}
          lastOutput={run?.node_runs?.items.filter((n) => n.node_id === node.id).pop()}
          onPin={(pinned) => onChange({ pinned })}
        />
      )}

      {!isAttachment && !["trigger", "loop", "loop_end"].includes(node.type) && (
        <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
          <Label size="small" weight="plus">If this node fails</Label>
          <select
            aria-label="If this node fails"
            value={node.on_error ?? "stop"}
            onChange={(e) => onChange({ on_error: e.target.value === "stop" ? undefined : (e.target.value as AutomationNode["on_error"]) })}
            style={{ padding: "6px 8px", borderRadius: 6, border: "1px solid var(--border-base, #e4e4e7)", background: "var(--bg-field, #fff)", color: "inherit", fontSize: 13 }}
          >
            <option value="stop">Fail the run</option>
            <option value="continue">Continue with the error as output</option>
            <option value="branch">Follow the error output</option>
          </select>
          {node.on_error && node.on_error !== "stop" && (
            <Text size="xsmall" className="text-ui-fg-muted">
              The next node receives <code>{"{ error: { message, node } }"}</code>.
              {durable ? " Applies after the retries are used up; a timeout still fails the run." : ""}
            </Text>
          )}
        </div>
      )}

      {!isAttachment && durable && node.type !== "trigger" && (
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          <Label size="small" weight="plus">Options (durable)</Label>
          {OPTIONS.map((o) => (
            <div key={o.key} style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <Text size="small" style={{ width: 130 }}>{o.label}</Text>
              <Input
                size="small"
                type="number"
                min={o.min}
                max={o.max}
                placeholder={o.hint}
                value={options[o.key] ?? ""}
                onChange={(e) => setOption(o.key, e.target.value)}
              />
            </div>
          ))}
        </div>
      )}

      {problems?.length ? (
        <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
          <Label size="small" weight="plus" className="text-ui-fg-error">Problems</Label>
          <ErrorAlert>
            <ul style={{ margin: 0, paddingLeft: 18 }}>
              {problems.map((problem) => <li key={problem}>{problem}</li>)}
            </ul>
          </ErrorAlert>
          {durable && onSwitchSimple && problems.some((p) => p.includes("needs execution_mode simple")) && (
            <div>
              <Button size="small" variant="secondary" isLoading={switching} onClick={onSwitchSimple}>
                Switch this automation to simple
              </Button>
            </div>
          )}
          {!durable && onSwitchDurable && problems.some((p) => p.includes("needs execution_mode durable")) && (
            <div>
              <Button size="small" variant="secondary" isLoading={switching} onClick={onSwitchDurable}>
                Switch this automation to durable
              </Button>
            </div>
          )}
        </div>
      ) : null}

      {onDelete && node.type !== "trigger" && (
        <Button size="small" variant="danger" onClick={onDelete}>Delete node</Button>
      )}
    </div>
    </ExpressionScopeContext.Provider>
  )
}
