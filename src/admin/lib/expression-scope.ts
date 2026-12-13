import type { AutomationGraph, AutomationTrigger, NodeRun } from "../../types"
import type { JsonSchema } from "./api"
import { resolve, isObject, type Definitions } from "./schema-form"

/** Where an example value came from, which decides how far to trust it. */
export type SampleSource = "run" | "schema" | "none"

export type Sample = { value: unknown; source: SampleSource }

const NONE: Sample = { value: undefined, source: "none" }

/** An example value shaped like a schema, to suggest field names from. */
export function sampleFromSchema(
  input: JsonSchema | undefined,
  definitions: Definitions,
  depth = 0
): unknown {
  if (depth > 6) {
    return {}
  }
  const schema = resolve(input, definitions)

  if (Array.isArray(schema.anyOf)) {
    const first = (schema.anyOf as JsonSchema[]).find((o) => o.type !== "null")
    return first ? sampleFromSchema(first, definitions, depth + 1) : null
  }
  if (Array.isArray(schema.enum)) return schema.enum[0]
  const type = Array.isArray(schema.type) ? schema.type.find((t: string) => t !== "null") : schema.type

  switch (type) {
    case "string":
      return ""
    case "number":
    case "integer":
      return 0
    case "boolean":
      return false
    case "array":
      return [sampleFromSchema(schema.items as JsonSchema, definitions, depth + 1)]
    case "object":
    default: {
      const properties = isObject(schema.properties) ? (schema.properties as Record<string, JsonSchema>) : {}
      return Object.fromEntries(
        Object.entries(properties).map(([key, value]) => [key, sampleFromSchema(value, definitions, depth + 1)])
      )
    }
  }
}

export type ScopeInput = {
  graph: AutomationGraph
  nodeId: string
  /** A run to take real values from: its trigger and the node log. */
  run?: { trigger: AutomationTrigger; node_runs?: { items: NodeRun[] } }
  /** Output schemas of workflows, by workflow id. */
  workflowOutputs: Map<string, { output: JsonSchema | null; definitions: Definitions }>
  variables?: Record<string, unknown> | null
}

export type Scope = {
  /** The output of the node(s) before this one: what `$json` is. */
  json: Sample
  trigger: Sample
  loop?: Sample
  vars: Record<string, unknown>
  /** What `$('Name').json` gives, by node name, for every other node. */
  nodes: Map<string, Sample>
}

/** A node's output, from the run when it ran in it, else guessed from its settings. */
function outputOf(
  graph: AutomationGraph,
  nodeId: string,
  input: ScopeInput,
  latest: Map<string, NodeRun>,
  seen = new Set<string>()
): Sample {
  const pinnedNode = graph.nodes.find((n) => n.id === nodeId)?.pinned
  if (pinnedNode) return { value: pinnedNode.output, source: "run" }
  const ran = latest.get(nodeId)
  if (ran && ran.status === "success" && ran.output !== undefined) {
    return { value: ran.output, source: "run" }
  }
  if (seen.has(nodeId)) return NONE
  seen.add(nodeId)

  const node = graph.nodes.find((n) => n.id === nodeId)
  if (!node) return NONE

  if (node.type === "loop" && input.run?.trigger.loop?.node_id === node.id) {
    return { value: input.run.trigger.data, source: "run" }
  }

  if (node.type === "trigger") {
    return input.run ? { value: input.run.trigger.data, source: "run" } : NONE
  }
  if (node.type === "set") {
    const values = (node.parameters as { values?: Record<string, unknown> } | undefined)?.values
    const base = (node.parameters as { keep_input?: boolean } | undefined)?.keep_input
      ? upstream(graph, nodeId, input, latest, seen)
      : NONE
    const own = isObject(values) ? Object.fromEntries(Object.keys(values).map((k) => [k, ""])) : {}
    return { value: { ...(isObject(base.value) ? base.value : {}), ...own }, source: "schema" }
  }
  if (node.type === "json") {
    try {
      const value = JSON.parse(String(node.parameters?.json ?? "{}")) as unknown
      const sample = (item: unknown): unknown => {
        if (typeof item === "string" && item.startsWith("=")) return ""
        if (Array.isArray(item)) return item.map(sample)
        if (isObject(item)) return Object.fromEntries(Object.entries(item).map(([key, child]) => [key, sample(child)]))
        return item
      }
      return { value: sample(value), source: "schema" }
    } catch {
      return NONE
    }
  }
  if (node.type === "if" || node.type === "wait") {
    return upstream(graph, nodeId, input, latest, seen)
  }
  if (node.type === "http_request") {
    return { value: { status: 200, headers: {}, body: {} }, source: "schema" }
  }
  if (node.type.startsWith("workflow:")) {
    const detail = input.workflowOutputs.get(node.type.slice("workflow:".length))
    return detail?.output
      ? { value: sampleFromSchema(detail.output, detail.definitions), source: "schema" }
      : NONE
  }
  if (node.type === "run_workflow" && typeof node.parameters?.workflow_id === "string") {
    const detail = input.workflowOutputs.get(node.parameters.workflow_id)
    const fields = node.parameters.output_fields as Record<string,string> | undefined
    const sample = detail?.output ? sampleFromSchema(detail.output, detail.definitions) : undefined
    const value = fields && Object.keys(fields).length ? Object.fromEntries(Object.entries(fields).map(([name,path]) =>
      [name, typeof path === "string" ? path.split(".").reduce<any>((obj,key)=>obj?.[key], sample) : undefined]
    )) : sample
    return value === undefined ? NONE : { value: node.parameters.each ? [value] : value, source:"schema" }
  }
  return NONE
}

/** What flows into a node: the output of the nodes that connect to it. */
function upstream(
  graph: AutomationGraph,
  nodeId: string,
  input: ScopeInput,
  latest: Map<string, NodeRun>,
  seen: Set<string>
): Sample {
  const sources = graph.connections.filter((c) => c.target === nodeId).map((c) => c.source)
  const samples = sources.map((id) => outputOf(graph, id, input, latest, new Set(seen)))
  // real data wins over a guess; with several sources the first usable one is used
  return samples.find((s) => s.source === "run") ?? samples.find((s) => s.source === "schema") ?? NONE
}

export function buildScope(input: ScopeInput): Scope {
  const latest = new Map<string, NodeRun>()
  for (const item of input.run?.node_runs?.items ?? []) latest.set(item.node_id, item)

  const nodes = new Map<string, Sample>()
  for (const node of input.graph.nodes) {
    if (node.id !== input.nodeId) {
      nodes.set(node.name, outputOf(input.graph, node.id, input, latest))
    }
  }

  return {
    json: upstream(input.graph, input.nodeId, input, latest, new Set([input.nodeId])),
    trigger: input.run ? { value: input.run.trigger, source: "run" } : { value: { type: "", data: {} }, source: "schema" },
    loop: input.run?.trigger.loop
      ? { value: input.run.trigger.loop, source: "run" }
      : { value: { index: 0, total: 1, parent_run_id: "", node_id: "" }, source: "schema" },
    vars: input.variables ?? {},
    nodes,
  }
}

export type Suggestion = {
  label: string
  /** What is written into the text; defaults to the label. */
  insert?: string
  detail?: string
  kind: "field" | "method" | "variable" | "function" | "node"
}

export type Completion = {
  /** The range of the text the suggestion replaces. */
  from: number
  to: number
  items: Suggestion[]
}

const STRING_METHODS = ["toUpperCase", "toLowerCase", "trim", "includes", "startsWith", "endsWith", "indexOf", "slice", "substring", "split", "replace", "replaceAll", "repeat", "padStart", "padEnd", "length", "isEmpty", "isNotEmpty", "toNumber", "toTitleCase", "isEmail", "extractDomain", "parseJson", "urlEncode", "urlDecode"]
const ARRAY_METHODS = ["length", "map", "filter", "find", "findIndex", "some", "every", "flatMap", "reduce", "sort", "reverse", "includes", "indexOf", "slice", "concat", "flat", "join", "first", "last", "isEmpty", "isNotEmpty", "sum", "average", "min", "max", "unique", "compact", "pluck"]
const NUMBER_METHODS = ["toFixed", "round", "floor", "ceil", "abs", "isEven", "isOdd", "toString"]
const OBJECT_METHODS = ["keys", "values", "entries", "isEmpty", "isNotEmpty", "hasField", "removeField", "merge"]

const TOP_LEVEL: Suggestion[] = [
  { label: "$json", detail: "output of the previous node", kind: "variable" },
  { label: "$trigger", detail: "what started the run", kind: "variable" },
  { label: "$loop", detail: "current durable loop iteration", kind: "variable" },
  { label: "$vars", detail: "the automation's variables", kind: "variable" },
  { label: "$('", insert: "$('", detail: "output of any node, by name", kind: "node" },
  { label: "$now", detail: "current time, ISO", kind: "variable" },
  { label: "$today", detail: "today's date", kind: "variable" },
  { label: "$workflow", detail: "id and name of this automation", kind: "variable" },
  { label: "$execution", detail: "id of this run", kind: "variable" },
  { label: "$if", insert: "$if(", detail: "$if(condition, then, else)", kind: "function" },
  { label: "$ifEmpty", insert: "$ifEmpty(", detail: "$ifEmpty(value, fallback)", kind: "function" },
  { label: "Math", kind: "variable" },
  { label: "JSON", kind: "variable" },
  { label: "Object", kind: "variable" },
  { label: "Number", insert: "Number(", kind: "function" },
  { label: "String", insert: "String(", kind: "function" },
  { label: "Boolean", insert: "Boolean(", kind: "function" },
  { label: "parseInt", insert: "parseInt(", kind: "function" },
  { label: "parseFloat", insert: "parseFloat(", kind: "function" },
]

const NAMESPACES: Record<string, string[]> = {
  Math: ["PI", "E", "abs", "ceil", "floor", "round", "trunc", "sign", "sqrt", "pow", "min", "max", "random"],
  JSON: ["parse", "stringify"],
  Object: ["keys", "values", "entries", "fromEntries"],
}

const SAMPLE_OBJECTS: Record<string, (scope: Scope) => Sample> = {
  $json: (s) => s.json,
  $trigger: (s) => s.trigger,
  $loop: (s) => s.loop ?? NONE,
  $vars: (s) => ({ value: s.vars, source: "run" }),
  $workflow: () => ({ value: { id: "", name: "" }, source: "schema" }),
  $execution: () => ({ value: { id: "" }, source: "schema" }),
}

function methodsFor(value: unknown): Suggestion[] {
  const names = typeof value === "string" ? STRING_METHODS : Array.isArray(value) ? ARRAY_METHODS
    : typeof value === "number" ? NUMBER_METHODS : isObject(value) ? OBJECT_METHODS : []
  return names.map((label) => ({ label, kind: "method" as const, ...(label === "length" ? {} : { insert: `${label}(` }) }))
}

const describeValue = (value: unknown): string | undefined =>
  value === undefined ? undefined : Array.isArray(value) ? "list" : value === null ? "null" : typeof value

/** The `{{ … }}` block the cursor is in: where its code starts, or -1. */
export function codeStart(text: string, cursor: number): number {
  const before = text.slice(0, cursor)
  const open = before.lastIndexOf("{{")
  if (open === -1 || before.lastIndexOf("}}") > open) return -1
  return open + 2
}

/**
 * Splits `$json.customer.em` into the thing that was reached and the
 * unfinished word. Understands `.field`, `?.field`, `[0]` and `$('Name').json`.
 */
function parseChain(chain: string): { base: string; steps: (string | number)[]; word: string; dotted: boolean } | null {
  const named = /^\$\(\s*(['"])(.*?)\1\s*\)/.exec(chain)
  let base: string
  let rest: string
  if (named) {
    base = `$(${named[2]})`
    rest = chain.slice(named[0].length)
  } else {
    const root = /^[A-Za-z_$][\w$]*/.exec(chain)
    if (!root) return null
    base = root[0]
    rest = chain.slice(root[0].length)
  }

  const steps: (string | number)[] = []
  let dotted = false
  let word = ""
  const token = /^(\?\.|\.)([A-Za-z_$][\w$]*)?|^\[(\d+)\]/
  while (rest.length) {
    const m = token.exec(rest)
    if (!m) return null
    if (m[3] !== undefined) {
      steps.push(Number(m[3]))
    } else if (m[2] !== undefined) {
      steps.push(m[2])
    } else {
      dotted = true
      word = ""
    }
    rest = rest.slice(m[0].length)
    if (m[1] && m[2] === undefined && rest.length) return null
  }
  if (typeof steps[steps.length - 1] === "string" && /[\w$]$/.test(chain) && !chain.endsWith("]")) {
    word = steps.pop() as string
    dotted = true
  } else if (chain.endsWith(".")) {
    dotted = true
  }
  return { base, steps, word, dotted }
}

function walk(sample: Sample, steps: (string | number)[]): Sample {
  let current = sample.value
  for (const step of steps) {
    if (typeof step === "number") {
      current = Array.isArray(current) ? current[step] : undefined
    } else if (isObject(current)) {
      current = current[step]
    } else if (Array.isArray(current) && step === "length") {
      current = current.length
    } else {
      return NONE
    }
    if (current === undefined) return NONE
  }
  return { value: current, source: sample.source }
}

/** Suggestions for the word before the cursor inside an expression. */
export function completionsAt(text: string, cursor: number, scope: Scope): Completion | null {
  const start = codeStart(text, cursor)
  if (start === -1) return null
  const code = text.slice(start, cursor)

  // `$('` followed by part of a node name
  const naming = /\$\(\s*(['"])([^'"]*)$/.exec(code)
  if (naming) {
    const prefix = naming[2].toLowerCase()
    const items = [...scope.nodes.keys()]
      .filter((name) => name.toLowerCase().startsWith(prefix))
      .map((name) => ({ label: name, insert: `${name}${naming[1]})`, kind: "node" as const }))
    return items.length ? { from: cursor - naming[2].length, to: cursor, items } : null
  }

  // the run of characters that can belong to one reference, ending at the cursor
  const chainMatch = /(?:\$\(\s*(['"]).*?\1\s*\)|[A-Za-z_$][\w$]*)(?:(?:\?\.|\.)[\w$]*|\[\d+\])*$/.exec(code)
  const lone = /(^|[^\w$.\])'"])$/.test(code)
  if (!chainMatch) {
    return lone ? { from: cursor, to: cursor, items: TOP_LEVEL } : null
  }

  const chain = chainMatch[0]
  const parsed = parseChain(chain)
  if (!parsed) return null
  const { base, steps, word, dotted } = parsed

  const wordStart = cursor - word.length
  const startsWith = (label: string) => label.toLowerCase().startsWith(word.toLowerCase())

  // no dot yet: the chain is a single name being typed
  if (!dotted && steps.length === 0 && !base.startsWith("$(")) {
    const items = TOP_LEVEL.filter((item) => item.label.toLowerCase().startsWith(base.toLowerCase()) && item.label !== base)
    return items.length ? { from: cursor - base.length, to: cursor, items } : null
  }
  if (!dotted) return null

  let target: Sample
  if (base.startsWith("$(")) {
    // `$('Name')` offers `json`; `$('Name').json…` walks that node's sample
    const name = base.slice(2, -1)
    const [first, ...more] = steps
    if (first === undefined) {
      return startsWith("json") ? { from: wordStart, to: cursor, items: [{ label: "json", kind: "field", detail: "its output" }] } : null
    }
    if (first !== "json") return null
    target = walk(scope.nodes.get(name) ?? NONE, more)
  } else if (SAMPLE_OBJECTS[base]) {
    target = walk(SAMPLE_OBJECTS[base](scope), steps)
  } else if (NAMESPACES[base] && steps.length === 0) {
    const items = NAMESPACES[base].filter(startsWith).map((label) => ({ label, kind: "function" as const }))
    return items.length ? { from: wordStart, to: cursor, items } : null
  } else {
    return null
  }

  const items: Suggestion[] = []
  if (isObject(target.value)) {
    for (const [key, value] of Object.entries(target.value)) {
      items.push({ label: key, kind: "field", detail: describeValue(value) })
    }
  }
  items.push(...methodsFor(target.value))
  const filtered = items.filter((item) => startsWith(item.label))
  return filtered.length ? { from: wordStart, to: cursor, items: filtered } : null
}
