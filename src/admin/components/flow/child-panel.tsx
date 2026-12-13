import { ChildOutput } from "./child-output"
import { Button, Text, Textarea } from "@medusajs/ui"
import { useQuery } from "@tanstack/react-query"
import { useState } from "react"
import { Link } from "react-router-dom"
import { contractOf, type Contract } from "../../../automation-contract"
import { checkSchemaDefinition } from "../../../discovery/schema-definition"
import type { AutomationGraph, AutomationNode, NodeRun } from "../../../types"
import { useAutomationVersions, useAutomationVersion, type Automation, type JsonSchema } from "../../lib/api"
import { sdk } from "../../lib/sdk"
import { sampleFromSchema } from "../../lib/expression-scope"
import { AutomationPicker } from "./automation-picker"
import { Field, SchemaForm } from "./schema-form"
import { Mapping, paths, WorkflowFields } from "./workflow-mapping"
import { SchemaOutline } from "./schema-outline"
import type { WorkflowTab } from "./workflow-panel"

type Params = Record<string, unknown>
type Reference = { id: string; name: string }
const link = (id: string) => "/automations/" + encodeURIComponent(id)

function SchemaInput({
  name,
  value,
  onChange,
}: {
  name: string
  value?: JsonSchema
  onChange: (schema?: JsonSchema) => void
}) {
  const [raw, setRaw] = useState(value ? JSON.stringify(value, null, 2) : "")
  const [error, setError] = useState("")
  function update(text: string) {
    setRaw(text)
    try {
      const next = text.trim() ? JSON.parse(text) : undefined
      const errors = next === undefined ? [] : checkSchemaDefinition(next, {}, name)
      if (errors.length) throw new Error(errors.join(", "))
      setError("")
      onChange(next)
    } catch (err) {
      setError((err as Error).message)
    }
  }
  return (
    <div className="flex flex-col gap-1">
      <label className="text-xs">
        {name} schema (JSON)
        <Textarea
          rows={5}
          spellCheck={false}
          value={raw}
          onChange={(e) => update(e.target.value)}
          placeholder='{"type":"object","properties":{"order_id":{"type":"string"}},"required":["order_id"]}'
        />
      </label>
      {error && (
        <Text size="xsmall" className="text-ui-fg-error">
          Last valid schema retained. {error}
        </Text>
      )}
    </div>
  )
}

export function ContractEditor({
  graph,
  id,
  onChange,
}: {
  graph: AutomationGraph
  id?: string
  onChange: (contract: Contract) => void
}) {
  const contract = contractOf(graph)
  const { data } = useQuery({
    queryKey: ["automation-relations", id],
    enabled: !!id,
    queryFn: () => sdk.client.fetch<{ parents: Reference[] }>("/admin" + link(id!) + "/relations"),
  })
  const [parents, setParents] = useState(contract.allowed_parents?.join(", ") ?? "")
  return (
    <details className="rounded-lg border border-ui-border-base p-3">
      <summary className="cursor-pointer text-sm font-medium">Reuse in other automations</summary>
      <div className="mt-3 flex flex-col gap-3">
        <label className="text-xs">
          Availability
          <select
            className="block w-full bg-ui-bg-field"
            value={contract.reusable === undefined ? "legacy" : contract.reusable ? "library" : "private"}
            onChange={(e) =>
              onChange({
                ...contract,
                reusable: e.target.value === "legacy" ? undefined : e.target.value === "library",
              })
            }
          >
            <option value="legacy">Callable, outside the library</option>
            <option value="library">Reusable library</option>
            <option value="private">Private · block automation calls</option>
          </select>
        </label>
        {contract.reusable !== false && (
          <>
            <label className="text-xs">
              Allowed parent IDs (comma separated, blank allows all)
              <Textarea
                rows={2}
                value={parents}
                onChange={(e) => {
                  const raw = e.target.value
                  setParents(raw)
                  const ids = raw
                    .split(",")
                    .map((s) => s.trim())
                    .filter(Boolean)
                  onChange({ ...contract, allowed_parents: ids.length ? ids : undefined })
                }}
              />
            </label>
            <SchemaInput
              name="Input"
              value={contract.input}
              onChange={(input) => onChange({ ...contract, input })}
            />
            <SchemaInput
              name="Output"
              value={contract.output}
              onChange={(output) => onChange({ ...contract, output })}
            />
            <Text size="xsmall">
              With an output schema, finish each result path with Return Data. Only one return may run.
            </Text>
          </>
        )}
        <strong className="text-xs">Called by</strong>
        {data?.parents.map((p) => (
          <Link className="text-xs text-ui-fg-interactive" key={p.id} to={link(p.id)}>
            {p.name}
          </Link>
        ))}
        {data && !data.parents.length && <Text size="xsmall">No saved callers.</Text>}
      </div>
    </details>
  )
}

export function ChildHistory({ id, run, active }: { id: string; run: string; active: boolean }) {
  const q = useQuery({
    queryKey: ["child-runs", id, run, active],
    queryFn: () =>
      sdk.client.fetch<{
        children: { id: string; automation_id: string; status: string; version: number; node_id: string }[]
      }>("/admin" + link(id) + "/relations", { query: { run } }),
    refetchInterval: (query) =>
      active || query.state.data?.children.some((r) => ["running", "waiting"].includes(r.status))
        ? 3000
        : false,
  })
  if (!q.data?.children.length) return null
  return (
    <details className="px-6 py-2 text-xs">
      <summary>Child runs ({q.data.children.length})</summary>
      <div className="max-h-80 overflow-auto">
        {q.data.children.map((r) => (
          <div key={r.id} className="py-1">
            <Link className="block text-ui-fg-interactive" to={link(r.automation_id) + "?run=" + r.id}>
              {r.node_id} · v{r.version} · {r.status} · {r.id} ↗
            </Link>
            <ChildOutput automationId={r.automation_id} runId={r.id} />
          </div>
        ))}
      </div>
    </details>
  )
}

function FlowPreview({ graph }: { graph: AutomationGraph }) {
  const named = (id: string) => graph.nodes.find((n) => n.id === id)?.name ?? id
  return (
    <div className="max-h-60 overflow-auto rounded-lg bg-ui-bg-subtle p-2 text-xs">
      {graph.connections.map((c, i) => (
        <div className="flex items-center gap-2 py-1" key={i}>
          <span className="rounded border border-ui-border-base bg-ui-bg-base p-1">{named(c.source)}</span>
          <span className="text-ui-fg-subtle">{c.output && c.output !== "main" ? c.output : ""} →</span>
          <span className="rounded border border-ui-border-base bg-ui-bg-base p-1">{named(c.target)}</span>
        </div>
      ))}
      {!graph.connections.length && graph.nodes.map((n) => n.name).join(", ")}
    </div>
  )
}

export function ChildPanel({
  node,
  owner,
  tab,
  setTab,
  last,
  change,
}: {
  node: AutomationNode
  owner?: string
  tab: WorkflowTab
  setTab: (t: WorkflowTab) => void
  last?: NodeRun
  change: (next: Params) => void
}) {
  const p = node.parameters ?? {}
  const id = typeof p.automation_id === "string" ? p.automation_id : ""
  const child = useQuery({
    queryKey: ["automation", id],
    enabled: !!id,
    queryFn: () => sdk.client.fetch<{ automation: Automation }>("/admin" + link(id)),
  }).data?.automation
  const versions = useAutomationVersions(id, !!id)
  const pinned = typeof p.version === "number" ? p.version : undefined
  const saved = useAutomationVersion(id, id ? pinned : undefined)
  const graph = pinned ? saved.data?.version.graph : child?.graph
  const spec = contractOf(graph)
  const patch = (next: Params) => change({ ...p, ...next })
  const field = p.for_each ? "items" : "input"
  const schema: JsonSchema | undefined = p.for_each ? { type: "array", items: spec.input ?? {} } : spec.input
  const value = p[field]
  const output =
    p.wait === false
      ? {
          type: "object",
          properties: {
            started: { type: "boolean" },
            run_id: { type: "string" },
            automation_id: { type: "string" },
          },
        }
      : p.for_each
        ? { type: "array", items: spec.output ?? {} }
        : spec.output
  const sample = last?.status === "success" ? last.output : output ? sampleFromSchema(output, {}) : undefined
  const [copied, setCopied] = useState("")
  return (
    <>
      <div className="flex flex-wrap gap-1">
        {(["Automation", "Inputs", "Output", "Settings", "Test"] as const).map((label) => {
          const t = label === "Automation" ? "Workflow" : label
          return (
            <Button
              type="button"
              size="small"
              key={label}
              variant={tab === t ? "secondary" : "transparent"}
              onClick={() => setTab(t)}
            >
              {label}
            </Button>
          )
        })}
      </div>
      <AutomationPicker
        reusable
        excludeId={owner}
        value={id}
        onChange={(next) => {
          if (next !== id) patch({ automation_id: next, version: undefined })
        }}
      />
      {child && (
        <>
          <div className="flex flex-wrap justify-between text-xs">
            <span>
              {child.execution_mode} · {graph?.nodes.length} nodes
            </span>
            <Link target="_blank" className="text-ui-fg-interactive" to={link(id)}>
              Open automation ↗
            </Link>
          </div>
          {saved.isError && (
            <Text className="text-ui-fg-error" size="xsmall">
              Pinned version unavailable.
            </Text>
          )}
          {tab === "Workflow" && (
            <>
              <Text size="small">{child.description}</Text>
              <select
                aria-label="Child graph version"
                className="bg-ui-bg-field text-xs"
                value={pinned ?? ""}
                onChange={(e) => patch({ version: e.target.value ? Number(e.target.value) : undefined })}
              >
                <option value="">Latest saved graph (v{child.version})</option>
                {versions.data?.versions
                  .filter((v) => v.version <= child.version)
                  .map((v) => (
                    <option key={v.version} value={v.version}>
                      Pin v{v.version} · {v.nodes} nodes
                    </option>
                  ))}
              </select>
              <Text size="xsmall">
                Variables, permissions and execution mode always use current settings.
              </Text>
              {graph && <FlowPreview graph={graph} />}
            </>
          )}
          {tab === "Inputs" && (
            <>
              <Text size="xsmall">
                {p.for_each
                  ? "One child call per item."
                  : "An unset input passes through the previous output."}
              </Text>
              <WorkflowFields.Provider value>
                {schema?.properties &&
                (value === undefined || (!!value && typeof value === "object" && !Array.isArray(value))) ? (
                  <SchemaForm
                    key={id + ":" + pinned}
                    schema={schema}
                    definitions={{}}
                    value={(value ?? {}) as Params}
                    onChange={(v) => patch({ [field]: v })}
                  />
                ) : (
                  <Field
                    label={p.for_each ? "Items" : "Input"}
                    schema={schema ?? {}}
                    definitions={{}}
                    value={value}
                    onChange={(v) => patch({ [field]: v })}
                  />
                )}
                <Mapping field={field} array={!!p.for_each} onChange={(v) => patch({ [field]: v })} />
                <Button
                  type="button"
                  size="small"
                  variant="secondary"
                  onClick={() => patch({ [field]: undefined })}
                >
                  Use incoming data
                </Button>
              </WorkflowFields.Provider>
            </>
          )}
          {tab === "Output" && (
            <>
              {output ? (
                <SchemaOutline schema={output} definitions={{}} />
              ) : (
                <Text size="xsmall">
                  Returns explicit Return Data or the last successful result. No schema declared.
                </Text>
              )}
              <Text size="xsmall">{last?.status === "success" ? "Selected run" : "Schema sample"}</Text>
              <pre className="max-h-48 overflow-auto text-xs">{JSON.stringify(sample, null, 2)}</pre>
              {copied === "denied" && <Text size="xsmall">Clipboard access unavailable.</Text>}
              {paths(sample, "$(" + JSON.stringify(node.name) + ").json").map((expr) => (
                <button
                  key={expr}
                  type="button"
                  className="text-left text-xs text-ui-fg-interactive"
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
            </>
          )}
          {tab === "Settings" && (
            <>
              <label className="text-xs">
                <input
                  type="checkbox"
                  checked={p.wait !== false}
                  disabled={!!p.for_each}
                  onChange={(e) => patch({ wait: e.target.checked })}
                />{" "}
                Wait for completion
              </label>
              <label className="text-xs">
                <input
                  type="checkbox"
                  checked={!!p.for_each}
                  onChange={(e) => patch({ for_each: e.target.checked, wait: true })}
                />{" "}
                Run once per item
              </label>
              {p.wait !== false && (
                <Field
                  label="Wait timeout (seconds, default 300)"
                  schema={{ type: "integer" }}
                  definitions={{}}
                  value={p.timeout_seconds}
                  onChange={(v) => patch({ timeout_seconds: v })}
                />
              )}
              {!!p.for_each && (
                <Field
                  label="Concurrency (1–5)"
                  schema={{ type: "integer" }}
                  definitions={{}}
                  value={p.concurrency}
                  onChange={(v) => patch({ concurrency: v })}
                />
              )}
            </>
          )}
        </>
      )}
    </>
  )
}
