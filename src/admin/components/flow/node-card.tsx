import {
  Adjustments,
  ArrowUturnLeft,
  Bolt,
  MapPin,
  Clock,
  CodeBranch,
  GlobeEurope,
  MagnifyingGlass,
  PlaySolid,
  XCircle,
  Tag,
  BellAlert,
  Phone,
  ArrowUpRightOnBox,
  ArrowPath,
  ArrowsPointingOut,
  BarsArrowDown,
  ChatBubble,
  CheckCircle,
  CircleStack,
  Envelope,
  Funnel,
  Layers3,
  ListBullet,
  Sparkles,
  SquaresPlus,
  Tools,
} from "@medusajs/icons"
import { Handle, Position, type Node, type NodeProps } from "@xyflow/react"
import type { ReactNode } from "react"
import { describeTriggers, triggersOf } from "../../../triggers"
import type { AttachmentPort, AutomationNode } from "../../../types"
import type { NodeState } from "../../lib/run-status"
import { INVENTORY_SYNC_ATTACHMENT_HEIGHT, NODE_HEIGHT, NODE_WIDTH } from "../../lib/layout"
import { Countdown } from "./countdown"

export type CardData = {
  node: AutomationNode
  title: string
  subtitle: string | null
  outputs: string[]
  attachmentKind?: string | string[] | null
  attachmentPorts?: AttachmentPort[]
  state: NodeState
  unreachable: boolean
  canRollback: boolean
  /** How many times the node ran in the selected run, when more than once. */
  runs: number
  durable: boolean
  selected: boolean
  /** Problems the server found with this node when saving. */
  errors?: string[]
  editable?: boolean
  /** The run is executing this node now. */
  pulsing?: boolean
  /** When a waiting node resumes; shown as a countdown. */
  waitingUntil?: string | null
  /** Progress through a durable loop and its current iteration. */
  loopProgress?: string
  /** Live status lines of a waiting node, such as approval votes. */
  progress?: string[]
}

export type CardNode = Node<CardData, "automation">

type Kind = "trigger" | "logic" | "data" | "network" | "time" | "workflow"

/** Tile colours by kind of node: an icon colour and a soft wash behind it. */
const KIND_STYLE: Record<Kind, { color: string; wash: string }> = {
  trigger: { color: "#d97706", wash: "rgba(245,158,11,0.16)" },
  logic: { color: "#7c3aed", wash: "rgba(139,92,246,0.15)" },
  data: { color: "#2563eb", wash: "rgba(59,130,246,0.15)" },
  network: { color: "#059669", wash: "rgba(16,185,129,0.15)" },
  time: { color: "#ea580c", wash: "rgba(249,115,22,0.16)" },
  workflow: { color: "#71717a", wash: "rgba(113,113,122,0.15)" },
}

const kindOf = (type: string): Kind => {
  if (type === "trigger") return "trigger"
  if (type.startsWith("inventory_")) return "data"
  if (["if", "switch", "stop", "loop", "loop_end", "merge", "no_op"].includes(type)) return "logic"
  if (["set", "json", "code", "postgres_query", "postgres_backup", "query", "metadata", "log", "filter", "sort", "limit", "aggregate", "summarize", "rename_fields", "validate_data", "split_out", "date_time", "crypto", "csv", "compression", "extract_from_file", "uploaded_file", "uploaded_files", "uploaded_csv", "uploaded_pdf", "remove_duplicates", "compare_datasets"].includes(type)) return "data"
  if (["http_request", "emit_event", "run_automation", "send_notification", "send_email", "send_sms", "show_notification", "respond_to_webhook", "file_upload", "convert_to_file", "pdf_generator", "s3_upload"].includes(type)) return "network"
  if (type === "wait" || type === "approval") return "time"
  return "workflow"
}

/** The colour of a kind of node, for the minimap. */
export const kindColor = (type: string) => KIND_STYLE[kindOf(type)].color

const STATE_STYLE: Record<NodeState, { border: string; badge: string | null; glyph: string; label: string | null }> = {
  idle: { border: "var(--border-base, #e4e4e7)", badge: null, glyph: "", label: null },
  success: { border: "var(--tag-green-icon, #10b981)", badge: "var(--tag-green-icon, #10b981)", glyph: "✓", label: "Succeeded" },
  failed: { border: "var(--tag-red-icon, #ef4444)", badge: "var(--tag-red-icon, #ef4444)", glyph: "✕", label: "Failed" },
  waiting: { border: "var(--tag-orange-icon, #f59e0b)", badge: "var(--tag-orange-icon, #f59e0b)", glyph: "…", label: "Waiting" },
  canceled: { border: "var(--border-strong, #a1a1aa)", badge: "var(--fg-muted, #a1a1aa)", glyph: "■", label: "Canceled" },
  skipped: { border: "var(--border-base, #e4e4e7)", badge: null, glyph: "", label: "Did not run" },
}

const iconFor = (type: string): ReactNode => {
  if (type === "trigger") return <Bolt />
  if (type === "if") return <CodeBranch />
  if (type === "wait") return <Clock />
  if (type === "switch") return <CodeBranch />
  if (type === "stop") return <XCircle />
  if (type === "query" || type === "order_lookup" || type === "customer_lookup") return <MagnifyingGlass />
  if (type === "inventory_sync") return <Layers3 />
  if (type === "inventory_csv_source") return <ListBullet />
  if (type === "inventory_erp_source") return <GlobeEurope />
  if (type === "sftp_source") return <CircleStack />
  if (type === "inventory_warehouse_mapping") return <MapPin />
  if (type === "inventory_quantity_limit") return <CheckCircle />
  if (type === "inventory_row_count") return <ListBullet />
  if (type === "inventory_delta_limit") return <ArrowsPointingOut />
  if (type === "price_sync") return <CircleStack />
  if (type === "price_mapping") return <Tag />
  if (type === "price_delta_limit") return <ArrowsPointingOut />
  if (type === "price_bounds") return <Adjustments />
  if (type === "product_import") return <SquaresPlus />
  if (type === "product_mapping") return <MapPin />
  if (type === "product_sku_pattern") return <CheckCircle />
  if (type === "catalog_export" || type === "order_export") return <ArrowUturnLeft />
  if (type === "catalog_csv_format" || type === "catalog_json_format") return <ListBullet />
  if (type === "catalog_file_destination" || type === "catalog_s3_destination" || type === "catalog_sftp_destination") return <CircleStack />
  if (type === "catalog_http_destination") return <GlobeEurope />
  if (type === "ai_agent" || type === "anthropic_model" || type === "openai_model") return <Sparkles />
  if (type === "agent_query_tool") return <Tools />
  if (type === "agent_http_tool") return <GlobeEurope />
  if (type === "agent_workflow_tool") return <PlaySolid />
  if (type === "agent_apply_actions") return <CheckCircle />
  if (type === "emit_event") return <BellAlert />
  if (type === "run_automation") return <ArrowUpRightOnBox />
  if (type === "metadata") return <Tag />
  if (type === "loop" || type === "loop_end") return <ArrowPath />
  if (type === "merge") return <SquaresPlus />
  if (type === "filter") return <Funnel />
  if (type === "sort") return <BarsArrowDown />
  if (type === "limit") return <ListBullet />
  if (type === "validate_data") return <CheckCircle />
  if (type === "rename_fields") return <ArrowsPointingOut />
  if (type === "aggregate" || type === "summarize") return <Layers3 />
  if (type === "split_out") return <ArrowsPointingOut />
  if (type === "send_email") return <Envelope />
  if (type === "send_sms") return <Phone />
  if (type === "send_notification" || type === "show_notification") return <BellAlert />
  if (type === "respond_to_webhook") return <ChatBubble />
  if (type === "approval") return <CheckCircle />
  if (type === "http_request") return <GlobeEurope />
  if (type === "compression") return <Layers3 />
  if (type === "extract_from_file") return <ListBullet />
  if (type === "code") return <CodeBranch />
  if (type === "postgres_query") return <CircleStack />
  if (type === "postgres_backup") return <CircleStack />
  if (type === "file_upload" || type === "convert_to_file" || type === "pdf_generator") return <ArrowUpRightOnBox />
  if (type === "uploaded_file" || type === "uploaded_files" || type === "uploaded_csv" || type === "uploaded_pdf") return <ListBullet />
  if (type === "s3_upload") return <GlobeEurope />
  if (type === "run_workflow" || type.startsWith("workflow:")) return <PlaySolid />
  return <Adjustments />
}

const trim = (value: string, max: number) =>
  value.length > max ? `${value.slice(0, max - 1)}…` : value

/** The one line under the title: the part of the settings that says most. */
export function describeNode(node: AutomationNode): string | null {
  const p = node.parameters ?? {}
  const text = (value: unknown) => (typeof value === "string" ? value : value == null ? "" : JSON.stringify(value))

  switch (node.type) {
    case "inventory_sync":
      return p.operation === "apply" ? "Apply stock" : p.operation === "preview" || !p.operation ? "Preview stock" : "Preview or apply"
    case "inventory_quantity_limit":
      return typeof p.maximum === "number" ? `Maximum ${p.maximum}` : null
    case "inventory_row_count":
      return `At least ${typeof p.minimum === "number" ? p.minimum : 1} row(s)`
    case "price_sync":
      return p.operation === "apply" ? "Apply prices" : p.operation === "preview" || !p.operation ? "Preview prices" : "Preview or apply"
    case "price_mapping":
      return p.amount_unit === "minor" ? "minor units" : "major units"
    case "price_delta_limit":
      return typeof p.max_change_percent === "number" ? `Max change ${p.max_change_percent}%` : null
    case "product_import":
      return p.operation === "apply" ? "Apply products" : p.operation === "preview" || !p.operation ? "Preview products" : "Preview or apply"
    case "product_mapping":
      return p.options && typeof p.options === "object" && Object.keys(p.options).length ? `options: ${Object.keys(p.options).join(", ")}` : "no options"
    case "catalog_export":
      return [p.status && p.status !== "any" ? `${p.status} products` : "all products", p.price_currencies ? `prices ${p.price_currencies}` : ""].filter(Boolean).join(" · ")
    case "order_export":
      return [p.status && p.status !== "any" ? `${p.status} orders` : "all orders", p.since ? `since ${p.since}` : "", p.until ? `before ${p.until}` : ""].filter(Boolean).join(" · ")
    case "catalog_csv_format":
      return p.delimiter && p.delimiter !== "," ? `delimiter ${p.delimiter}` : "comma separated"
    case "catalog_json_format":
      return p.pretty ? "indented JSON" : "JSON"
    case "catalog_file_destination":
      return p.access === "public" ? "public file" : "private file"
    case "catalog_s3_destination":
      return p.bucket ? trim(`${p.bucket}${p.key ? `/${p.key}` : ""}`, 40) : null
    case "sftp_source":
      return p.path ? trim(`${p.format === "json" ? "json" : "csv"} ${p.path}`, 44) : null
    case "catalog_sftp_destination":
      return p.directory ? trim(`sftp ${p.directory}`, 40) : "sftp"
    case "catalog_http_destination":
      return p.url ? trim(`${p.method ?? "PUT"} ${p.url}`, 44) : null
    case "order_lookup":
      return trim([p.order_id && "by order id", p.display_id && "by number", p.customer_email && "by email", p.customer_id && "by customer", p.status && p.status !== "any" && `${p.status}`].filter(Boolean).join(" · ") || "latest orders", 44)
    case "customer_lookup":
      return trim([p.email && "by email", p.customer_id && "by id", p.include_order_summary && "with orders"].filter(Boolean).join(" · ") || "latest customers", 44)
    case "ai_agent":
      return typeof p.prompt === "string" && p.prompt ? trim(p.prompt.startsWith("=") ? "task from an expression" : p.prompt, 44) : null
    case "openai_model":
      return trim(`${text(p.model)}${p.base_url ? ` · ${p.base_url}` : ""}`, 44)
    case "anthropic_model":
      return text(p.model ?? "claude-sonnet-5-5")
    case "agent_query_tool":
      return Array.isArray(p.entities) && p.entities.length ? trim(`reads ${p.entities.join(", ")}`, 44) : null
    case "agent_workflow_tool":
      return p.workflow_id ? trim(`proposes ${p.workflow_id}`, 44) : null
    case "agent_apply_actions":
      return Array.isArray(p.allowed_workflows) && p.allowed_workflows.length ? trim(`may run ${p.allowed_workflows.join(", ")}`, 44) : null
    case "agent_http_tool":
      return p.base_url ? trim(`GET ${p.base_url}`, 44) : null
    case "product_sku_pattern":
      return typeof p.pattern === "string" ? trim(p.pattern, 40) : null
    case "price_bounds":
      return [p.minimum !== undefined && `min ${p.minimum}`, p.maximum !== undefined && `max ${p.maximum}`].filter(Boolean).join(" · ") || null
    case "inventory_delta_limit":
      return typeof p.max_change_percent === "number" ? `Max change ${p.max_change_percent}%` : null
    case "code":
      return p.mode === "run_each" ? "run for each item" : "run once with all items"
    case "compression":
      return p.operation === "decompress" ? "decompress archive" : "compress files"
    case "extract_from_file":
      return p.format === "csv" ? "parse CSV" : p.format === "json" ? "parse JSON" : "detect CSV or JSON"
    case "postgres_query":
      return p.query ? trim(text(p.query).split("\n")[0], 42) : "run SQL against PostgreSQL"
    case "s3_upload": {
      const labels: Record<string, string> = { upload: "upload", list: "list", metadata: "metadata", download: "download" }
      const operation = labels[String(p.operation ?? "upload")] ?? "S3"
      return trim(p.bucket ? `${operation} · ${text(p.bucket)}${p.key && p.operation !== "list" ? `/${text(p.key)}` : ""}` : operation, 44)
    }
    case "if":
      return p.condition ? trim(text(p.condition).replace(/^=/, ""), 42) : null
    case "switch":
      return p.value !== undefined ? trim(text(p.value).replace(/^=/, ""), 42) : null
    case "stop":
      return p.fail ? trim(`fail: ${text(p.message)}`, 44) : p.message ? trim(text(p.message), 44) : "ends this path"
    case "query":
      return p.entity ? trim(text(p.entity), 44) : null
    case "emit_event":
      return p.name ? trim(text(p.name), 44) : null
    case "metadata":
      return p.entity && p.operation ? trim(`${text(p.operation)} ${text(p.entity)}`, 44) : null
    case "http_request":
      return p.url ? trim(`${text(p.method) || "GET"} ${text(p.url)}`, 44) : null
    case "run_automation":
      return p.automation_id ? (p.wait === false ? "starts, does not wait" : "waits for the result") : null
    case "run_workflow":
      return p.workflow_id ? trim(text(p.workflow_id), 44) : null
    case "loop":
      return p.items ? trim(`each of ${text(p.items).replace(/^=/, "")}`, 44) : "each item of the input"
    case "merge":
      return text(p.mode ?? "append").replace(/_/g, " ")
    case "filter":
      return p.condition ? trim(text(p.condition).replace(/^=/, ""), 42) : null
    case "sort":
      return p.by ? trim(`${text(p.by).replace(/^=/, "")} ${p.order === "desc" ? "↓" : "↑"}`, 44) : "by value"
    case "limit":
      return p.count !== undefined ? `${p.from === "end" ? "last" : "first"} ${text(p.count)}` : null
    case "summarize":
      return Array.isArray(p.group_by) && p.group_by.length ? trim(p.group_by.join(", "), 44) : "the whole list"
    case "validate_data":
      return Array.isArray(p.rules) ? trim(p.rules.map(rule => rule?.field).join(", "), 44) : null
    case "rename_fields":
      return Array.isArray(p.mappings) ? trim(p.mappings.map(m => m?.from + " → " + m?.to).join(", "), 44) : null
    case "aggregate":
      return p.group_by ? trim(`by ${text(p.group_by)}`, 44) : "the whole list"
    case "split_out":
      return p.field ? trim(text(p.field), 44) : "the input list"
    case "pdf_generator":
      return p.title ? trim(text(p.title), 44) : null
    case "send_sms":
      return p.to ? trim(`${text(p.to).replace(/^=/, "")}${p.template ? ` · ${text(p.template)}` : ""}`, 44) : null
    case "send_notification":
      return trim([p.channel, p.to || p.subject || p.template, p.preview_only === true ? "Preview" : ""].filter(Boolean).map(v => text(v).replace(/^=/, "")).join(" · "), 44)
    case "show_notification":
      return p.to ? trim(`${text(p.to).replace(/^=/, "")}${p.subject ? ` · ${text(p.subject)}` : ""}`, 44) : null
    case "send_email":
      return p.to ? trim(`${text(p.to).replace(/^=/, "")}${p.template ? ` · ${text(p.template)}` : ""}`, 44) : null
    case "respond_to_webhook":
      return `status ${p.status ?? 200}`
    case "approval":
      {
        const amount = p.timeout ?? p.timeout_hours
        const unit = p.timeout !== undefined ? text(p.timeout_unit) || "hours" : "hours"
        const limit = amount !== undefined && amount !== "" ? ` · ${text(amount)} ${unit}` : ""
        return p.title ? trim(`${text(p.title).replace(/^=/, "")}${limit}`, 44) : `waits for a person${limit}`
      }
    case "wait":
      return p.until ? `until ${trim(text(p.until), 30)}` : p.seconds ? `${text(p.seconds)} seconds` : null
    case "set": {
      const count = Object.keys((p.values as object) ?? {}).length
      return count ? `${count} field${count === 1 ? "" : "s"}` : null
    }
    case "json": {
      try {
        const value = JSON.parse(String(p.json ?? "{}")) as unknown
        if (Array.isArray(value)) return `array · ${value.length} item${value.length === 1 ? "" : "s"}`
        if (value === null) return "null"
        if (typeof value === "object") {
          const count = Object.keys(value).length
          return `object · ${count} key${count === 1 ? "" : "s"}`
        }
        return typeof value
      } catch {
        return "invalid JSON"
      }
    }
    default:
      if (node.type.startsWith("workflow:")) {
        return trim(node.type.slice("workflow:".length), 44)
      }
      return null
  }
}

/** A small round marker on a corner of the tile. */
const Badge = ({ corner, background, title, children }: { corner: string; background: string; title?: string; children: ReactNode }) => (
  <span
    title={title}
    style={{
      position: "absolute",
      ...(corner === "tr" ? { top: -7, right: -7 } : corner === "tl" ? { top: -7, left: -7 } : corner === "bl" ? { bottom: -7, left: -7 } : { bottom: -7, right: -7 }),
      minWidth: 18,
      height: 18,
      padding: "0 4px",
      boxSizing: "border-box",
      borderRadius: 999,
      background,
      color: "#fff",
      fontSize: 10,
      fontWeight: 700,
      lineHeight: "18px",
      textAlign: "center",
      border: "2px solid var(--bg-base, #fff)",
      boxShadow: "0 1px 2px rgba(0,0,0,.2)",
    }}
  >
    {children}
  </span>
)

/** What starts the automation, for the line under the trigger tile. */
export function describeTrigger(automation: {
  trigger_type: string
  trigger_event: string | null
  trigger_cron: string | null
  trigger_timezone: string | null
  triggers?: unknown
}): string {
  const list = triggersOf(automation)
  if (list.length > 1) return trim(describeTriggers(automation), 40)
  switch (automation.trigger_type) {
    case "cron":
      return trim(`${automation.trigger_cron ?? ""} ${automation.trigger_timezone ?? "UTC"}`.trim(), 40)
    case "event":
      return trim(automation.trigger_event ?? "event", 40)
    default:
      return automation.trigger_type
  }
}

export function NodeCard({ data }: NodeProps<CardNode>) {
  const style = STATE_STYLE[data.state]
  const kind = KIND_STYLE[kindOf(data.node.type)]
  const isTrigger = data.node.type === "trigger"
  const legacyInventorySync = data.node.type === "inventory_sync" && (
    data.node.parameters?.source !== undefined || data.node.parameters?.mapping !== undefined
  )
  const ports = legacyInventorySync ? [] : data.attachmentPorts ?? []
  const isAttachment = Boolean(data.attachmentKind)
  const source = (data.node.parameters?.source as { operation?: string } | undefined)?.operation
  const options = data.node.options
  const dimmed = data.state === "skipped" || data.unreachable
  const hasErrors = Boolean(data.errors?.length)
  const outputs = data.outputs.length
  const height = NODE_HEIGHT + Math.max(0, outputs - 2) * 24
  const portSize = data.editable ? 12 : 9
  const port = { background: "var(--fg-muted, #a1a1aa)", width: portSize, height: portSize, border: "2px solid var(--bg-base, #fff)" }
  const extras = [
    data.canRollback && data.durable ? "undoable: undone by its own compensation if a later node fails" : null,
    options?.max_retries ? `${options.max_retries} retries` : null,
    options?.timeout_seconds ? `${options.timeout_seconds}s timeout` : null,
  ].filter(Boolean) as string[]

  return (
    <div style={{ width: NODE_WIDTH, height: height + (legacyInventorySync ? INVENTORY_SYNC_ATTACHMENT_HEIGHT : ports.length ? 28 : 0), position: "relative", opacity: dimmed ? 0.5 : 1 }}>
      <div
        className={data.pulsing ? "automation-pulse" : undefined}
        style={{
          position: "absolute",
          inset: "0 0 auto",
          height,
          boxSizing: "border-box",
          // the trigger is rounded on its left: "the flow starts here"
          borderRadius: isTrigger ? "36px 16px 16px 36px" : 16,
          background: `linear-gradient(${kind.wash}, ${kind.wash}), var(--bg-base, #fff)`,
          color: kind.color,
          border: `${data.state === "idle" && !hasErrors && !data.pulsing ? 1.5 : 2.5}px ${data.unreachable ? "dashed" : "solid"} ${
            hasErrors ? "var(--tag-red-icon, #ef4444)" : data.pulsing ? "var(--tag-orange-icon, #f59e0b)" : style.border
          }`,
          boxShadow: data.selected
            ? "0 0 0 3px var(--bg-interactive, #3b82f6)"
            : "var(--elevation-card-rest, 0 1px 2px rgba(0,0,0,0.08))",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
        }}
        title={extras.length ? extras.join("\n") : undefined}
      >
        <span style={{ display: "flex", transform: "scale(1.9)" }}>{iconFor(data.node.type)}</span>

        {style.badge && (
          <Badge corner="tr" background={style.badge} title={style.label ?? undefined}>{style.glyph}</Badge>
        )}
        {hasErrors && (
          <Badge corner="tl" background="var(--tag-red-icon, #ef4444)" title={data.errors!.join("\n")}>!</Badge>
        )}
        {!hasErrors && data.runs > 1 && (
          <Badge corner="tl" background="var(--fg-muted, #71717a)" title={`Ran ${data.runs} times`}>×{data.runs}</Badge>
        )}
        {data.node.pinned && (
          <Badge corner="bl" background="var(--bg-interactive, #3b82f6)" title="Pinned: test runs use the saved sample instead of running this node">
            <MapPin style={{ width: 9, height: 9, verticalAlign: "-1px" }} />
          </Badge>
        )}
        {extras.length > 0 && (
          <Badge corner="br" background="var(--fg-muted, #71717a)" title={extras.join("\n")}>
            <ArrowUturnLeft style={{ width: 9, height: 9, verticalAlign: "-1px" }} />
          </Badge>
        )}
      </div>

      {!isTrigger && !isAttachment && <Handle type="target" position={Position.Left} style={{ ...port, top: height / 2 }} />}
      {isAttachment && <Handle id="attachment" type="source" position={Position.Top} style={{ ...port, background: kind.color }} />}
      {ports.map(({ id, label }, index) => (
        <Handle
          key={id}
          id={`attachment:${id}`}
          type="target"
          position={Position.Bottom}
          style={{ ...port, left: ((index + 1) * 100) / (ports.length + 1) + "%", top: height, bottom: "auto",
            background: kind.color, transform: "translate(-50%, -50%)" }}
        >
          <span style={{ position: "absolute", top: 12 + index % 2 * 13, left: "50%", transform: "translateX(-50%)",
            color: "var(--fg-subtle, #71717a)", fontSize: 9, background: "var(--bg-base, #fff)",
            pointerEvents: "none", whiteSpace: "nowrap" }}>{label}</span>
        </Handle>
      ))}

      {data.outputs.map((output, index) => {
        const top = height * (index + 1) / (outputs + 1)
        return (
          <Handle key={output} id={output} type="source" position={Position.Right} style={{ ...port, top }}>
            {outputs > 1 && (
              <span
                style={{
                  position: "absolute",
                  left: 12,
                  top: "50%",
                  transform: "translateY(-50%)",
                  fontSize: 10,
                  color: "var(--fg-subtle, #71717a)",
                  background: "var(--bg-base, #fff)",
                  padding: "0 3px",
                  borderRadius: 4,
                  pointerEvents: "none",
                  whiteSpace: "nowrap",
                }}
              >
                {output}
              </span>
            )}
          </Handle>
        )
      })}

      <div
        style={{
          position: "absolute",
          top: ports.length ? undefined : height + 8,
          bottom: ports.length ? height + 35 : undefined,
          left: "50%",
          transform: "translateX(-50%)",
          width: 150,
          textAlign: "center",
          lineHeight: "15px",
        }}
      >
        <div style={{ fontSize: 12, fontWeight: 600, color: "var(--fg-base, #18181b)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
          {data.title}
        </div>
        {data.subtitle && (
          <div style={{ fontFamily: "'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, monospace", fontSize: 10.5, color: "var(--fg-subtle, #71717a)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
            {data.subtitle}
          </div>
        )}
        {data.loopProgress && (
          <div style={{ marginTop: 2, color: "var(--tag-orange-text, #b45309)", fontSize: 10.5, fontWeight: 600, whiteSpace: "nowrap" }}>
            {data.loopProgress}
          </div>
        )}
        {data.state === "waiting" && data.waitingUntil && (
          <div style={{ marginTop: 3, color: "var(--tag-orange-text, #b45309)", fontSize: 10.5, fontWeight: 600 }}>
            <Countdown until={data.waitingUntil} />
          </div>
        )}
        {data.state === "waiting" && data.progress?.map((line, i) => (
          <div key={i} style={{ marginTop: i ? 0 : 2, color: "var(--fg-subtle, #71717a)", fontSize: 10.5, fontWeight: i ? 400 : 600, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
            {line}
          </div>
        ))}
        {data.unreachable && (
          <div style={{ fontSize: 10.5, color: "var(--fg-muted, #a1a1aa)" }}>never runs</div>
        )}
        {hasErrors && (
          <div style={{ fontSize: 10.5, color: "var(--tag-red-text, #b91c1c)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={data.errors!.join("\n")}>
            {data.errors!.length === 1 ? data.errors![0] : `${data.errors!.length} problems`}
          </div>
        )}
        {legacyInventorySync && (
          <div aria-label="Inventory Sync attachments" style={{ marginTop: 4, color: "var(--fg-subtle, #71717a)" }}>
            <div style={{ height: 8, width: 0, margin: "0 auto", borderLeft: "1px dashed currentColor" }} />
            <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 4, position: "relative" }}>
              <div aria-hidden style={{ position: "absolute", top: 0, left: "16%", right: "16%", borderTop: "1px dashed currentColor" }} />
              {[source === "csv" ? "CSV" : source === "erp" ? "ERP" : "Source", "Mapping", "Validation"].map((label) => (
                <div key={label}>
                  <div style={{ height: 6, width: 0, margin: "0 auto", borderLeft: "1px dashed currentColor" }} />
                  <div style={{ padding: "2px 3px", borderRadius: 5, border: "1px solid var(--border-base, #e4e4e7)", background: "var(--bg-base, #fff)", fontSize: 10 }}>
                    {label}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
