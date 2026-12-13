import { Button, Input, Text } from "@medusajs/ui"
import { useRef, useState } from "react"
import type { AutomationNode, NodeRun } from "../../../types"
import { useWorkflowDetail } from "../../lib/api"
import { sampleFromSchema } from "../../lib/expression-scope"
import { describe, resolve } from "../../lib/schema-form"
import { validateAgainstSchema } from "../../../discovery/validate-input"
import { SchemaForm, Field } from "./schema-form"
import { SchemaOutline } from "./schema-outline"
import { WorkflowPicker } from "./workflow-picker"
import { Mapping, paths, WorkflowFields } from "./workflow-mapping"

type Params = Record<string, unknown>
export const workflowTabs = ["Workflow", "Inputs", "Output", "Settings", "Test"] as const
export type WorkflowTab = (typeof workflowTabs)[number]

export function WorkflowPanel({
  node,
  tab,
  setTab,
  durable,
  last,
  change,
}: {
  node: AutomationNode
  tab: WorkflowTab
  setTab: (t: WorkflowTab) => void
  durable: boolean
  last?: NodeRun
  change: (p: Params) => void
}) {
  const p = node.parameters ?? {}
  const id = typeof p.workflow_id === "string" ? p.workflow_id : undefined
  const query = useWorkflowDetail(id)
  const w = query.data?.workflow
  const drafts = useRef(new Map<string, Params>())
  const [previous, setPrevious] = useState<unknown>()
  const [view, setView] = useState("Schema")
  const [copied, setCopied] = useState("")
  const [alias, setAlias] = useState("")
  const [path, setPath] = useState("")
  const fields = (p.output_fields ?? {}) as Record<string, string>
  const patch = (changes: Params) => change({ ...p, ...changes })
  const input = (next: unknown) => patch({ input: next })
  const outputSample = w?.output ? sampleFromSchema(w.output, w.definitions) : undefined
  const sample =
    view === "Last execution" ? last?.output : view === "Pinned" ? node.pinned?.output : outputSample
  const base = "$(" + JSON.stringify(node.name) + ").json"
  const schema = w?.input && p.each ? { type: "array", items: w.input } : w?.input
  const errors =
    schema && w
      ? validateAgainstSchema(p.input === undefined ? {} : p.input, schema, w.definitions, "input")
      : []
  const carry =
    w && schema && previous && typeof previous === "object" && !Array.isArray(previous)
      ? Object.fromEntries(
          Object.entries(previous).filter(([key, value]) => {
            const field = resolve(schema, w.definitions).properties?.[key]
            return field && !validateAgainstSchema(value, field, w.definitions).length
          }),
        )
      : {}
  const objectForm =
    schema &&
    w &&
    describe(schema, w.definitions).kind === "object" &&
    (p.input === undefined || (!!p.input && typeof p.input === "object" && !Array.isArray(p.input)))
  return (
    <>
      <div className="flex flex-wrap gap-1" aria-label="Workflow editor">
        {workflowTabs.map((t) => (
          <Button
            type="button"
            size="small"
            key={t}
            variant={t === tab ? "secondary" : "transparent"}
            aria-pressed={t === tab}
            onClick={() => setTab(t)}
          >
            {t}
          </Button>
        ))}
      </div>
      <WorkflowPicker
        value={id}
        onChange={(next, defaults) => {
          if (next === id) return
          if (id) drafts.current.set(id, p)
          setPrevious(p.input)
          change(drafts.current.get(next) ?? { workflow_id: next, input: defaults })
          setTab("Inputs")
        }}
      />
      {query.isLoading && id && <Text size="xsmall">Loading workflow…</Text>}
      {query.isError && id && (
        <Text size="xsmall" className="text-ui-fg-error">
          Workflow unavailable. Check the ID or select another workflow.
        </Text>
      )}
      {w && (
        <>
          <Text size="xsmall" className="text-ui-fg-muted">
            {w.source} · {w.category || "Other"} ·{" "}
            {w.input ? "Input schema available" : "Unverified JSON input"}
          </Text>
          {w.restricted && <Text size="xsmall">Execution restricted by server policy.</Text>}
          {(w.require_approval || !!p.require_approval) && (
            <Text size="xsmall">
              Requires a direct connection from Human approval’s approved output in durable mode.
            </Text>
          )}
          {(tab === "Workflow" || tab === "Settings") && (
            <>
              <Text size="small">{w.summary || w.description}</Text>
              <Text size="xsmall">
                {durable
                  ? w.steps.filter((s) => s.compensable).length +
                    " of " +
                    w.steps.length +
                    " steps declare compensation. Rollback also requires a nested workflow transaction."
                  : "Simple mode has no downstream rollback."}
              </Text>
              <Text size="xsmall">
                {w.retry_safe
                  ? "Server policy permits repeat dispatch after a workflow error."
                  : "Retry safety unknown. Durable retries block repeat dispatch after an uncertain outcome."}
              </Text>
            </>
          )}
          {tab === "Workflow" && (
            <details>
              <summary>Workflow steps</summary>
              {w.steps.map((s) => (
                <Text size="xsmall" key={s.name}>
                  {s.name} · {s.compensable ? "Has compensation" : "No compensation"}
                </Text>
              ))}
            </details>
          )}
          {tab === "Inputs" && (
            <>
              <div className="flex flex-wrap gap-2">
                <Button
                  size="small"
                  type="button"
                  variant="secondary"
                  onClick={() => {
                    if (window.confirm("Replace this workflow input with its defaults?")) input(w.defaults)
                  }}
                >
                  Reset inputs
                </Button>
                <Button
                  size="small"
                  type="button"
                  variant="secondary"
                  onClick={() => {
                    if (window.confirm("Replace the input with the previous output?")) input("={{ $json }}")
                  }}
                >
                  Use previous output
                </Button>
              </div>
              {objectForm && Object.keys(carry).length > 0 && (
                <Button
                  type="button"
                  size="small"
                  variant="secondary"
                  onClick={() => {
                    input({ ...carry, ...(p.input as Params) })
                    setPrevious(undefined)
                  }}
                >
                  Fill missing fields from previous workflow
                </Button>
              )}
              <WorkflowFields.Provider value>
                {objectForm ? (
                  <SchemaForm
                    key={w.id}
                    schema={schema!}
                    definitions={w.definitions}
                    value={(p.input ?? {}) as Params}
                    onChange={input}
                  />
                ) : (
                  <Field
                    key={w.id}
                    schema={schema ?? { type: "object", additionalProperties: true }}
                    definitions={w.definitions}
                    value={p.input}
                    onChange={input}
                    label="Workflow input"
                  />
                )}
                {!!p.each && <Mapping field="input" array onChange={input} />}
              </WorkflowFields.Provider>
              {errors.map((message, i) => (
                <Text size="xsmall" className="text-ui-fg-error" key={i}>
                  {message}
                </Text>
              ))}
              {!errors.length && schema && (
                <Text size="xsmall">Static checks passed. Validate expressions in Test.</Text>
              )}
            </>
          )}
          {tab === "Settings" && (
            <>
              <label className="text-xs">
                <input
                  type="checkbox"
                  checked={!!p.each}
                  onChange={(e) => patch({ each: e.target.checked })}
                />{" "}
                Run once per item in an array of workflow inputs
              </label>
              <label className="text-xs">
                <input
                  type="checkbox"
                  checked={w.require_approval || !!p.require_approval}
                  disabled={w.require_approval}
                  onChange={(e) => patch({ require_approval: e.target.checked })}
                />{" "}
                Require human approval
              </label>
              {durable && (
                <Field
                  label="Optional cross-run key"
                  schema={{
                    type: "string",
                    description:
                      "A key can be used once per automation and node. Leave empty for protection within each run.",
                  }}
                  definitions={{}}
                  value={p.idempotency_key}
                  onChange={(v) => patch({ idempotency_key: v || undefined })}
                />
              )}
            </>
          )}
          {tab === "Output" && (
            <>
              <select
                aria-label="Output source"
                className="bg-ui-bg-field text-xs"
                value={view}
                onChange={(e) => setView(e.target.value)}
              >
                {["Schema", "Sample", "Pinned", "Last execution"].map((v) => (
                  <option key={v}>{v}</option>
                ))}
              </select>
              {view === "Schema" ? (
                <SchemaOutline schema={w.output} definitions={w.definitions} />
              ) : (
                <pre className="max-h-52 overflow-auto text-xs">
                  {sample === undefined ? "No data available" : JSON.stringify(sample, null, 2)}
                </pre>
              )}
              <Text size="xsmall">Copy a downstream expression</Text>
              <div className="max-h-40 overflow-auto">
                {paths(
                  view === "Schema" || view === "Sample"
                    ? p.each
                      ? [Object.keys(fields).length ? fields : sample]
                      : Object.keys(fields).length
                        ? fields
                        : sample
                    : sample,
                  base,
                ).map((expr) => (
                  <button
                    type="button"
                    key={expr}
                    className="block text-left text-xs text-ui-fg-interactive"
                    onClick={async () => {
                      try {
                        await navigator.clipboard.writeText("={{ " + expr + " }}")
                        setCopied(expr)
                      } catch {
                        setCopied("denied")
                      }
                    }}
                  >
                    {expr}
                    {copied === expr ? " ✓" : ""}
                  </button>
                ))}
                {copied === "denied" && <Text size="xsmall">Clipboard access unavailable.</Text>}
              </div>
              <Text size="xsmall">
                Keep only named fields from each result. Leave empty for the full result.
              </Text>
              {Object.entries(fields).map(([key, v]) => (
                <button
                  type="button"
                  className="text-left text-xs"
                  key={key}
                  onClick={() => {
                    const next = { ...fields }
                    delete next[key]
                    patch({ output_fields: next })
                  }}
                >
                  {key} ← {v} ×
                </button>
              ))}
              <Input
                size="small"
                placeholder="Result path, e.g. 0.id"
                value={path}
                onChange={(e) => setPath(e.target.value)}
              />
              <Input
                size="small"
                placeholder="Output name"
                value={alias}
                onChange={(e) => setAlias(e.target.value)}
              />
              <Button
                type="button"
                variant="secondary"
                size="small"
                disabled={!path.trim() || !alias.trim()}
                onClick={() => {
                  patch({ output_fields: { ...fields, [alias.trim()]: path.trim() } })
                  setAlias("")
                  setPath("")
                }}
              >
                Keep field
              </Button>
            </>
          )}
        </>
      )}
    </>
  )
}
