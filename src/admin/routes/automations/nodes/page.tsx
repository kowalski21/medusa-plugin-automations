import { defineRouteConfig } from "@medusajs/admin-sdk"
import { BookOpen, MagnifyingGlass } from "@medusajs/icons"
import { Badge, Button, Container, FocusModal, Heading, Input, Text } from "@medusajs/ui"
import { useMemo, useState } from "react"
import { Link } from "react-router-dom"
import { useNodeTypes, useWorkflowCatalog, useWorkflowDetail, type WorkflowDetail, type NodeTypeInfo, type WorkflowInfo } from "../../../lib/api"
import { withAutomationQueryClient } from "../../../components/query-provider"

type GuideEntry = { id: string; label: string; description: string; category: string; kind: "node" | "workflow"; typeInfo?: NodeTypeInfo; workflow?: WorkflowInfo }

const EXAMPLES: Record<string, { setup: string; input: string; output: string }> = {
  send_notification: {
    setup: JSON.stringify({ channel: "feed", subject: "Order ready", text: "=Order #{{ $json.display_id }} is packed.", preview_only: true }, null, 2),
    input: '{ "display_id": 1042 }',
    output: '{ "display_id": 1042, "channel": "feed", "previewed": true, "notification_id": null }',
  },
  set: { setup: '{\n  "fields": { "greeting": "Hello {{ $json.customer.first_name }}", "total": "={{ $json.items.length }}" }\n}', input: '{ "customer": { "first_name": "Ava" }, "items": ["book", "pen"] }', output: '{ "customer": { "first_name": "Ava" }, "items": ["book", "pen"], "greeting": "Hello Ava", "total": 2 }' },
  json: { setup: '{\n  "json": { "kind": "welcome", "email": "={{ $json.email }}", "enabled": true }\n}', input: '{ "email": "ava@example.com" }', output: '{ "kind": "welcome", "email": "ava@example.com", "enabled": true }' },
  query: { setup: '{\n  "entity": "customer",\n  "fields": ["id", "email", "first_name"],\n  "filters": { "email": "={{ $json.email }}" },\n  "limit": 1\n}', input: '{ "email": "ava@example.com" }', output: '{ "customers": [{ "id": "cus_123", "email": "ava@example.com", "first_name": "Ava" }] }' },
  if: { setup: '{ "condition": "={{ $json.order.total > 100 }}" }', input: '{ "order": { "total": 125 } }', output: 'Routes to the true output. The false output is not run.' },
  pdf_generator: {
    setup: '{ "title": "Invoice", "reference": "={{ $json.order_number }}", "items": "={{ $json.items }}", "columns": [{"field":"title","label":"Item"},{"field":"quantity","label":"Qty","align":"right"}], "total": "=Total: {{ $json.amount }}", "filename": "invoice.pdf" }',
    input: '{ "order_number": "INV-104", "items": [{"title":"Coffee","quantity":2}], "amount": "GHS 120" }',
    output: "A private invoice.pdf in the File Module. Use $json.file.id in the next step.",
  },
  summarize: { setup: '{ "group_by": ["channel", "currency"], "operations": [{"op":"sum","field":"total","as":"sales"}] }', input: '[{"channel":"web","currency":"GHS","total":40},{"channel":"web","currency":"GHS","total":20}]', output: '[{"channel":"web","currency":"GHS","sales":60}]' },
  validate_data: { setup: '{ "rules": [{"field":"qty","kind":"integer","min":0}] }', input: '[{"qty":3},{"qty":-1}]', output: '{"valid":[{"qty":3}],"invalid":[{"index":1,"item":{"qty":-1},"errors":["qty: minimum 0"]}]}' },
  rename_fields: { setup: '{ "mappings": [{"from":"Product Code","to":"sku"}] }', input: '[{"Product Code":"A1","qty":2}]', output: '[{"sku":"A1","qty":2}]' },
  run_once: { setup: '{ "key": "={{ $json.id }}" }', input: '{ "id": "ord_123" }', output: "The first claim follows first. Later claims follow duplicate." },
  rate_limit: { setup: '{ "key": "supplier", "limit": 5, "seconds": 60 }', input: '{}', output: "Five calls follow allowed per window. Further calls follow limited." },
  persistent_storage: { setup: '{ "operation": "set", "key": "cursor", "value": "={{ $json.next }}" }', input: '{ "next": "page2" }', output: '{ "input": { "next": "page2" }, "found": true, "value": "page2" }' },
  debounce: { setup: '{ "key": "={{ $json.sku }}", "seconds": 30 }', input: '{ "sku": "shirt" }', output: "Only the last update in the burst follows latest." },
  wait_for_event: { setup: '{ "event": "order.canceled", "field": "id", "expected": "={{ $json.id }}", "seconds": 3600 }', input: '{ "id": "ord_123" }', output: "Follow matched on cancellation of this order, or timeout after an hour." },
  wait: { setup: '{ "seconds": 30 }', input: '{ "order_id": "ord_123" }', output: 'Pauses for 30 seconds, then continues with the same input.' },
  log: { setup: '{ "label": "Customer received", "include_input": true }', input: '{ "customer_id": "cus_123" }', output: 'Writes a labeled entry to the run log and passes the input through.' },
  http_request: { setup: '{\n  "method": "GET",\n  "url": "https://api.example.com/customers/{{ $json.id }}"\n}', input: '{ "id": "cus_123" }', output: '{ "status": 200, "body": { "id": "cus_123", "tier": "gold" } }' },
  filter: { setup: '{ "condition": "={{ $item.price > 20 }}" }', input: '[{ "price": 12 }, { "price": 35 }]', output: '[{ "price": 35 }]' },
  limit: { setup: '{ "count": 2 }', input: '["first", "second", "third"]', output: '["first", "second"]' },
  emit_event: { setup: '{ "name": "customer.reviewed", "data": { "customer_id": "={{ $json.id }}" } }', input: '{ "id": "cus_123" }', output: 'Emits customer.reviewed with { "customer_id": "cus_123" }; passes input through.' },
}

const prettySchema = (schema: Record<string, any> | null | undefined) => JSON.stringify(schema ?? { note: "No settings schema supplied for this node." }, null, 2)

function NodeFlowDiagram({ entry, input, output }: { entry: GuideEntry; input: string; output: string }) {
  const glyph = entry.id === "if" || entry.id === "switch" ? "◇" : entry.id === "wait" || entry.id === "approval" ? "◷" : entry.id === "http_request" ? "↗" : entry.id === "query" ? "⌕" : entry.id === "json" || entry.id === "set" ? "{}" : entry.kind === "workflow" ? "▶" : "ƒ"
  return (
    <div className="rounded-xl border bg-ui-bg-subtle p-5">
      <div className="mb-4 flex items-center justify-between"><Text size="small" weight="plus">Data through this node</Text><Text size="xsmall" className="text-ui-fg-muted">Illustrated example</Text></div>
      <svg viewBox="0 0 720 170" role="img" aria-label={`${entry.label} node diagram showing input and output`} className="h-40 w-full">
        <defs><marker id="guide-arrow" markerWidth="8" markerHeight="8" refX="6" refY="4" orient="auto"><path d="M0,0 L8,4 L0,8 z" fill="#9ca3af" /></marker></defs>
        <path d="M156 82 H263" stroke="#9ca3af" strokeWidth="2" markerEnd="url(#guide-arrow)" />
        <path d="M457 82 H564" stroke="#9ca3af" strokeWidth="2" markerEnd="url(#guide-arrow)" />
        <rect x="12" y="30" width="144" height="104" rx="12" fill="var(--bg-base, #fff)" stroke="var(--border-base, #d4d4d8)" />
        <text x="84" y="62" textAnchor="middle" fill="#71717a" fontSize="12" fontWeight="600">INPUT</text>
        <text x="84" y="88" textAnchor="middle" fill="#27272a" fontSize="13">JSON data</text>
        <text x="84" y="110" textAnchor="middle" fill="#71717a" fontSize="10">from trigger / prior node</text>
        <rect x="263" y="20" width="194" height="124" rx="18" fill="#eff6ff" stroke="#3b82f6" strokeWidth="3" />
        <circle cx="360" cy="60" r="22" fill="#dbeafe" />
        <text x="360" y="68" textAnchor="middle" fill="#2563eb" fontSize="22" fontWeight="700">{glyph}</text>
        <text x="360" y="103" textAnchor="middle" fill="#18181b" fontSize="14" fontWeight="700">{entry.label.length > 22 ? `${entry.label.slice(0, 20)}…` : entry.label}</text>
        <text x="360" y="124" textAnchor="middle" fill="#71717a" fontSize="10">{entry.id}</text>
        <rect x="564" y="30" width="144" height="104" rx="12" fill="var(--bg-base, #fff)" stroke="var(--border-base, #d4d4d8)" />
        <text x="636" y="62" textAnchor="middle" fill="#71717a" fontSize="12" fontWeight="600">OUTPUT</text>
        <text x="636" y="88" textAnchor="middle" fill="#27272a" fontSize="13">{entry.typeInfo?.outputs?.[0] ?? "main"}</text>
        <text x="636" y="110" textAnchor="middle" fill="#71717a" fontSize="10">to next node</text>
      </svg>
      <div className="grid gap-4 md:grid-cols-2">
        <div className="min-w-0"><Text size="xsmall" weight="plus" className="text-ui-fg-subtle">INPUT EXAMPLE</Text><pre className="mt-2 max-h-32 overflow-auto rounded-md bg-ui-bg-base p-3 text-xs">{input}</pre></div>
        <div className="min-w-0"><Text size="xsmall" weight="plus" className="text-ui-fg-subtle">OUTPUT EXAMPLE</Text><pre className="mt-2 max-h-32 overflow-auto rounded-md bg-ui-bg-base p-3 text-xs">{output}</pre></div>
      </div>
    </div>
  )
}

function NodeGuideModal({ entry, onClose }: { entry: GuideEntry | null; onClose: () => void }) {
  const sample = entry?.typeInfo ? EXAMPLES[entry.typeInfo.type] : undefined
  const parameters = entry?.typeInfo?.parameters
  const workflow = useWorkflowDetail(entry?.workflow?.id).data?.workflow
  const explanation = entry?.description || "This node performs one step in an automation and passes its result to connected nodes."
  const inputExample = sample?.input ?? (entry?.kind === "workflow" ? prettySchema(workflow?.input ?? { example: "Supply the workflow's required input fields." }) : '{\n  "example": "Incoming JSON from the trigger or previous node"\n}')
  const outputExample = sample?.output ?? (entry?.kind === "workflow" ? "Workflow result is passed to the next connected node." : `Data continues through output: ${(entry?.typeInfo?.outputs ?? ["main"]).join(", ")}.`)
  return (
    <FocusModal open={!!entry} onOpenChange={(open) => !open && onClose()}>
      <FocusModal.Content className="!max-w-4xl">
        <FocusModal.Header>
          <div className="flex items-center gap-x-3"><div><FocusModal.Title>{entry?.label}</FocusModal.Title><FocusModal.Description>{entry?.kind === "workflow" ? workflow?.node_type : entry?.typeInfo?.type}</FocusModal.Description></div><Badge>{entry?.category}</Badge></div>
        </FocusModal.Header>
        <FocusModal.Body className="overflow-y-auto">
          <div className="mx-auto w-full max-w-3xl py-6">
            <div className="mb-5"><Heading level="h2">What it does</Heading><Text className="text-ui-fg-subtle mt-2">{explanation}</Text></div>
            {entry && <NodeFlowDiagram entry={entry} input={inputExample} output={outputExample} />}
            <div className="my-5 rounded-lg border p-4"><Text size="small" weight="plus">Use case</Text><Text size="small" className="text-ui-fg-subtle mt-1">{entry?.kind === "workflow" ? `Use ${entry?.label} when you need the commerce operation it performs as part of a larger automation.` : `Use ${entry?.label} when this step needs to perform the following action: ${explanation}`}</Text><Text size="xsmall" className="text-ui-fg-muted mt-2">Connect a trigger or upstream node to the input. The result shown above is passed from this node’s output port to the next connected step.</Text></div>
            <GuideTabs entry={entry} sample={sample} parameters={parameters} workflow={workflow} explanation={explanation} />
          </div>
        </FocusModal.Body>
        <FocusModal.Footer><FocusModal.Close asChild><Button variant="secondary">Close</Button></FocusModal.Close></FocusModal.Footer>
      </FocusModal.Content>
    </FocusModal>
  )
}

function GuideTabs({ entry, sample, parameters, workflow, explanation }: { entry: GuideEntry | null; sample?: { setup: string; input: string; output: string }; parameters?: Record<string, any> | null; workflow?: WorkflowDetail; explanation: string }) {
  const [tab, setTab] = useState("example")
  const exampleSetup = sample?.setup ?? (entry?.kind === "workflow" ? prettySchema(workflow ? { input: workflow.node_type, required_modules: workflow.required_modules } : null) : prettySchema(parameters))
  const input = sample?.input ?? (entry?.kind === "workflow" ? "{\n  \"example\": \"Provide the fields required by this workflow.\"\n}" : "{}")
  const output = sample?.output ?? (entry?.kind === "workflow" ? prettySchema(workflow ? { output: "See workflow catalog for the discovered output shape." } : null) : `Passes data through according to its output ports: ${(entry?.typeInfo?.outputs ?? ["main"]).join(", ")}.`)
  return (
    <div>
      <div className="mb-4 flex gap-x-2 border-b">
        {[["overview", "Overview"], ["example", "Example"], ["settings", "Settings"]].map(([value, label]) => <Button key={value} size="small" variant={tab === value ? "primary" : "transparent"} onClick={() => setTab(value)}>{label}</Button>)}
      </div>
      {tab === "overview" && <div className="space-y-4"><Text>{explanation}</Text><div><Text size="small" weight="plus">Outputs</Text><Text size="small" className="text-ui-fg-subtle">{entry?.kind === "workflow" ? "Workflow result becomes this node’s output." : (entry?.typeInfo?.outputs ?? ["main"]).join(" · ")}</Text></div>{entry?.typeInfo?.durable_only && <Badge>Durable mode only</Badge>}{entry?.typeInfo?.simple_only && <Badge>Simple mode only</Badge>}</div>}
      {tab === "example" && <div className="space-y-4"><Text size="small" className="text-ui-fg-subtle">Example settings</Text><pre className="overflow-auto rounded-lg bg-ui-bg-subtle p-4 text-xs">{exampleSetup}</pre><Text size="small" weight="plus">Input</Text><pre className="overflow-auto rounded-lg bg-ui-bg-subtle p-4 text-xs">{input}</pre><Text size="small" weight="plus">Result</Text><pre className="overflow-auto rounded-lg bg-ui-bg-subtle p-4 text-xs">{output}</pre></div>}
      {tab === "settings" && <div className="space-y-3"><Text size="small" className="text-ui-fg-subtle">Settings accepted by this node.</Text><pre className="overflow-auto rounded-lg bg-ui-bg-subtle p-4 text-xs">{prettySchema(entry?.kind === "workflow" ? workflow?.input : parameters)}</pre><Text size="small" weight="plus">Output ports</Text><Text size="small" className="text-ui-fg-subtle">{entry?.kind === "workflow" ? "main" : (entry?.typeInfo?.outputs ?? ["main"]).join(", ")}</Text></div>}
    </div>
  )
}

const NodesGuidePage = () => {
  const { data: nodesData, isLoading: nodesLoading, error: nodesError } = useNodeTypes()
  const { data: workflowsData, isLoading: workflowsLoading } = useWorkflowCatalog()
  const [search, setSearch] = useState("")
  const [selected, setSelected] = useState<GuideEntry | null>(null)
  const entries = useMemo<GuideEntry[]>(() => [
    ...(nodesData?.node_types ?? []).map((node) => ({ id: node.type, label: node.label, description: node.description ?? "", category: "Built-in / custom node", kind: "node" as const, typeInfo: node })),
    ...(workflowsData?.workflows ?? []).filter((workflow) => !workflow.hidden).map((workflow) => ({ id: workflow.node_type, label: workflow.label, description: workflow.description ?? workflow.summary ?? "", category: workflow.category ?? "Medusa workflow", kind: "workflow" as const, workflow })),
  ], [nodesData, workflowsData])
  const filtered = entries.filter((entry) => `${entry.label} ${entry.id} ${entry.description} ${entry.category}`.toLowerCase().includes(search.toLowerCase()))
  const grouped = filtered.reduce<Record<string, GuideEntry[]>>((groups, entry) => ((groups[entry.category] ??= []).push(entry), groups), {})

  return (
    <Container className="divide-y p-0">
      <div className="flex flex-col gap-y-4 px-6 py-5">
        <Link to="/automations" className="text-ui-fg-subtle" style={{ fontSize: 12 }}>‹ Automations</Link>
        <div className="flex items-start justify-between gap-x-6"><div><Heading>Node guide</Heading><Text size="small" className="text-ui-fg-subtle mt-1">Learn what each automation node does, what it accepts, and see it in a working example.</Text></div><Badge>{entries.length} nodes</Badge></div>
        <div className="relative max-w-xl"><MagnifyingGlass className="absolute left-3 top-2.5 text-ui-fg-muted" /><Input className="pl-9" placeholder="Search nodes, workflows, or what they do…" value={search} onChange={(event) => setSearch(event.target.value)} /></div>
      </div>
      <div className="px-6 py-5">
        {(nodesLoading || workflowsLoading) && <Text className="text-ui-fg-subtle">Loading the registered nodes…</Text>}
        {nodesError && <Text className="text-ui-fg-error">Could not load node definitions: {(nodesError as Error).message}</Text>}
        {!nodesLoading && filtered.length === 0 && <Text className="text-ui-fg-subtle">No nodes match “{search}”.</Text>}
        <div className="space-y-7">{Object.entries(grouped).map(([group, items]) => <section key={group}><div className="mb-3 flex items-center gap-x-2"><Heading level="h2">{group}</Heading><Badge>{items.length}</Badge></div><div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">{items.map((entry) => <button key={`${entry.kind}:${entry.id}`} onClick={() => setSelected(entry)} className="rounded-lg border bg-ui-bg-base p-4 text-left transition-colors hover:bg-ui-bg-subtle"><div className="mb-2 flex items-center justify-between gap-x-3"><Text weight="plus">{entry.label}</Text><span className="text-ui-fg-muted font-mono text-xs">{entry.kind === "workflow" ? "workflow" : entry.id}</span></div><Text size="small" className="text-ui-fg-subtle line-clamp-2">{entry.description || "Open the guide to see settings and an example."}</Text><Text size="xsmall" className="text-ui-fg-interactive mt-3">View guide →</Text></button>)}</div></section>)}</div>
      </div>
      <NodeGuideModal entry={selected} onClose={() => setSelected(null)} />
    </Container>
  )
}

export const config = defineRouteConfig({ label: "Node guide", icon: BookOpen })
export default withAutomationQueryClient(NodesGuidePage)
