import type { AutomationGraph } from "../../types"
import type { TriggerConfig } from "../../triggers"
import { TRIGGER_TYPE } from "./graph-edit"
import { cleanNotes, type Note } from "./notes"

export const FILE_FORMAT = "medusa-automation"

type Point = { x: number; y: number }

/** An automation as a file: everything that is the flow itself, none of what is specific to one install. */
export type AutomationFile = {
  format: typeof FILE_FORMAT
  version: 1
  name: string
  description?: string | null
  trigger_type: "manual" | "event" | "webhook" | "cron"
  trigger_event?: string | null
  trigger_cron?: string | null
  trigger_timezone?: string | null
  /** Every trigger; the `trigger_*` fields above describe the first. */
  triggers?: TriggerConfig[]
  execution_mode: "simple" | "durable"
  variables?: Record<string, unknown> | null
  graph: AutomationGraph
  layout?: Record<string, Point>
  notes?: Note[]
}

type Source = {
  name: string
  description?: string | null
  trigger_type: string
  trigger_event?: string | null
  trigger_cron?: string | null
  trigger_timezone?: string | null
  triggers?: unknown
  execution_mode: string
  variables?: Record<string, unknown> | null
  graph: AutomationGraph
  metadata?: Record<string, unknown> | null
}

/**
 * Leaves out the id, the webhook token, whether it is active, and the failure
 * handler (which points at another automation of this install).
 */
export function toFile(automation: Source, layout?: Record<string, Point>, notes?: Note[]): AutomationFile {
  return {
    format: FILE_FORMAT,
    version: 1,
    name: automation.name,
    ...(automation.description ? { description: automation.description } : {}),
    trigger_type: automation.trigger_type as AutomationFile["trigger_type"],
    ...(automation.trigger_event ? { trigger_event: automation.trigger_event } : {}),
    ...(automation.trigger_cron ? { trigger_cron: automation.trigger_cron } : {}),
    ...(automation.trigger_timezone ? { trigger_timezone: automation.trigger_timezone } : {}),
    ...(Array.isArray(automation.triggers) && automation.triggers.length > 1 ? { triggers: exportTriggers(automation.triggers as TriggerConfig[]) } : {}),
    execution_mode: automation.execution_mode as AutomationFile["execution_mode"],
    ...(automation.variables && Object.keys(automation.variables).length ? { variables: automation.variables } : {}),
    graph: structuredClone(automation.graph),
    ...(layout && Object.keys(layout).length ? { layout } : {}),
    ...(notes?.length ? { notes } : {}),
  }
}

/** Several triggers travel in the file; each keeps its settings but loses the schedule's next time. */
const exportTriggers = (triggers: TriggerConfig[]): TriggerConfig[] =>
  triggers.map((t) => (t.type === "cron" ? { id: t.id, type: "cron", cron: t.cron, timezone: t.timezone ?? null } : t))

const TRIGGERS = ["manual", "event", "webhook", "cron"]
const MODES = ["simple", "durable"]

/** Parses a file's text. Returns the automation, or a message saying what is wrong with it. */
export function parseFile(text: string): { file: AutomationFile } | { error: string } {
  let raw: any
  try {
    raw = JSON.parse(text)
  } catch {
    return { error: "This is not valid JSON" }
  }
  if (!raw || typeof raw !== "object" || raw.format !== FILE_FORMAT) {
    return { error: "This is not an exported automation (its format is not \"medusa-automation\")" }
  }
  if (raw.version !== 1) return { error: `Unsupported file version ${String(raw.version)}` }
  if (typeof raw.name !== "string" || !raw.name.trim()) return { error: "The automation has no name" }
  if (!TRIGGERS.includes(raw.trigger_type)) return { error: "The trigger type is missing or unknown" }
  if (!MODES.includes(raw.execution_mode)) return { error: "The execution mode is missing or unknown" }
  const graph = raw.graph
  if (!graph || !Array.isArray(graph.nodes) || !Array.isArray(graph.connections)) return { error: "The graph is missing" }
  if (!graph.nodes.some((n: any) => n?.type === TRIGGER_TYPE)) return { error: "The graph has no trigger node" }
  if (graph.nodes.some((n: any) => !n || typeof n.id !== "string" || typeof n.name !== "string" || typeof n.type !== "string")) {
    return { error: "A node in the graph is missing its id, name or type" }
  }

  return {
    file: {
      format: FILE_FORMAT,
      version: 1,
      name: raw.name.trim(),
      description: typeof raw.description === "string" ? raw.description : null,
      trigger_type: raw.trigger_type,
      trigger_event: typeof raw.trigger_event === "string" ? raw.trigger_event : null,
      trigger_cron: typeof raw.trigger_cron === "string" ? raw.trigger_cron : null,
      trigger_timezone: typeof raw.trigger_timezone === "string" ? raw.trigger_timezone : null,
      execution_mode: raw.execution_mode,
      triggers: Array.isArray(raw.triggers) ? raw.triggers.filter((t: any) => t && ["event", "cron", "webhook"].includes(t.type)) : undefined,
      variables: raw.variables && typeof raw.variables === "object" && !Array.isArray(raw.variables) ? raw.variables : null,
      graph: {
        nodes: graph.nodes,
        connections: graph.connections,
        ...(Array.isArray(graph.attachments) ? { attachments: graph.attachments } : {}),
      },
      layout: raw.layout && typeof raw.layout === "object" ? raw.layout : undefined,
      notes: cleanNotes(raw.notes),
    },
  }
}

/** The body of `POST /admin/automations` that creates this file as a new, inactive automation. */
export function toCreateBody(file: AutomationFile, name = file.name) {
  const metadata: Record<string, unknown> = {}
  if (file.layout) metadata.layout = file.layout
  if (file.notes?.length) metadata.notes = file.notes
  return {
    name,
    description: file.description ?? undefined,
    is_active: false,
    trigger_type: file.trigger_type,
    ...(file.triggers?.length ? { triggers: file.triggers } : {}),
    trigger_event: file.trigger_type === "event" ? file.trigger_event ?? undefined : undefined,
    trigger_cron: file.trigger_type === "cron" ? file.trigger_cron ?? undefined : undefined,
    trigger_timezone: file.trigger_type === "cron" ? file.trigger_timezone ?? undefined : undefined,
    execution_mode: file.execution_mode,
    variables: file.variables ?? undefined,
    graph: file.graph,
    metadata: Object.keys(metadata).length ? metadata : undefined,
  }
}

/** A file name from the automation's name. */
export const fileNameFor = (name: string) =>
  `${name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "automation"}.automation.json`
