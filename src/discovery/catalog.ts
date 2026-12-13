import { workflowPreset } from "./workflow-presets"
import fs from "node:fs"
import path from "node:path"
import {
  extractManifest,
  loadTypeScript,
  manifestFingerprint,
  WorkflowManifest,
} from "./extract"
import { JsonSchema } from "./schema"
import { getOverride, WorkflowOverride } from "./overrides"
import { listRuntimeWorkflows } from "./runtime"
import { validateAgainstSchema } from "./validate-input"

export type DiscoveryOptions = {
  projectRoot?: string
  /** Extra packages that export workflows besides `@medusajs/core-flows`. */
  packages?: string[]
  /** Where the manifest is cached. */
  manifestPath?: string
}

export type WorkflowCatalogEntry = {
  id: string
  /** The node type that runs this workflow, `workflow:<id>`. */
  node_type: string
  label: string
  /** `core`, `app`, a package name, or `unknown` when no types were found. */
  source: string
  category: string | null
  summary: string | null
  description: string | null
  /** True when the input and output types were found. */
  typed: boolean
  hooks: string[]
  steps: { name: string; compensable: boolean }[]
  required_modules: string[]
  preset?: boolean
  defaults?: Record<string, unknown>
  require_approval?: boolean
  restricted?: boolean
  retry_safe?: boolean
  /** At least one step declares compensation. */
  can_rollback: boolean
  /** Hidden from the palette; the workflow can still be used by id. */
  hidden: boolean
  /** True when an admin changed anything about it. */
  customized: boolean
}

export type WorkflowCatalogDetail = WorkflowCatalogEntry & {
  input: JsonSchema | null
  output: JsonSchema | null
  /** The named types the schemas refer to with `$ref`. */
  definitions: Record<string, JsonSchema>
  /** What discovery found, before any override. */
  discovered: {
    input: JsonSchema | null
    output: JsonSchema | null
    definitions: Record<string, JsonSchema>
  }
  override: WorkflowOverride | null
}

let cached: WorkflowManifest | undefined
let refreshing: Promise<WorkflowManifest | undefined> | undefined

export const defaultManifestPath = (projectRoot = process.cwd()) =>
  path.join(projectRoot, ".medusa", "automations", "workflows.json")

function readManifest(file: string): WorkflowManifest | undefined {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"))
    return parsed?.format === 1 ? (parsed as WorkflowManifest) : undefined
  } catch {
    return undefined
  }
}

/**
 * Loads the cached manifest and, when it is missing or out of date and
 * TypeScript is available, builds a new one. Safe to call more than once.
 * Without TypeScript (a production install) the cached file is used as is;
 * create it at build time with `medusa-automations discover`.
 */
export async function loadCatalog(
  options: DiscoveryOptions = {},
  logger?: { info(m: string): void; warn(m: string): void }
): Promise<WorkflowManifest | undefined> {
  const projectRoot = options.projectRoot ?? process.cwd()
  const file = options.manifestPath ?? defaultManifestPath(projectRoot)

  cached ??= readManifest(file)
  const fresh =
    cached?.fingerprint === manifestFingerprint({ projectRoot, packages: options.packages })
  if (fresh) {
    return cached
  }

  const ts = loadTypeScript(projectRoot)
  if (!ts) {
    return cached
  }

  refreshing ??= (async () => {
    try {
      // let the server finish starting before the heavy part
      await new Promise((resolve) => setImmediate(resolve))
      const started = Date.now()
      const manifest = extractManifest({
        projectRoot,
        ts,
        packages: options.packages,
        onWarning: (message) => logger?.warn(`Automations: ${message}`),
      })
      fs.mkdirSync(path.dirname(file), { recursive: true })
      fs.writeFileSync(file, JSON.stringify(manifest))
      cached = manifest
      logger?.info(
        `Automations: discovered ${Object.keys(manifest.workflows).length} workflows in ${
          Date.now() - started
        } ms`
      )
      return manifest
    } catch (error) {
      logger?.warn(`Automations: workflow discovery failed: ${(error as Error).message}`)
      return cached
    } finally {
      refreshing = undefined
    }
  })()
  return refreshing
}

export const resetCatalogCache = () => {
  cached = undefined
}

const labelOf = (id: string) =>
  id.replace(/[-_]+/g, " ").replace(/^\w/, (c) => c.toUpperCase())

function entryFor(
  runtime: ReturnType<typeof listRuntimeWorkflows>[number],
  manifest: WorkflowManifest | undefined
): WorkflowCatalogEntry {
  const typed = manifest?.workflows[runtime.id]
  const override = getOverride(runtime.id)
  const preset = workflowPreset(runtime.id)
  return {
    id: runtime.id,
    node_type: `workflow:${runtime.id}`,
    preset: Boolean(preset),
    defaults: preset?.defaults,
    require_approval: preset?.requireApproval,
    restricted: Boolean(preset?.allowedAutomations || preset?.allowedTrialActors || preset?.disabled),
    retry_safe: preset?.retrySafe,
    label: override?.label ?? preset?.label ?? labelOf(runtime.id),
    source: typed?.source ?? "unknown",
    category: override?.category ?? preset?.category ?? typed?.category ?? null,
    summary: typed?.summary ?? null,
    description: override?.description ?? typed?.description ?? null,
    typed: Boolean(preset?.input) || Boolean(typed) || Boolean(override?.input),
    hooks: typed?.hooks ?? [],
    steps: runtime.steps,
    required_modules: runtime.required_modules,
    can_rollback: runtime.steps.some((step) => step.compensable),
    hidden: override?.hidden ?? false,
    customized: Boolean(
      override &&
        (override.label || override.description || override.category ||
          override.hidden || override.input || override.output || override.definitions)
    ),
  }
}

/**
 * Every workflow registered in this process, with what is known about it.
 * Registered workflows come from the live registry so the list is always
 * runnable; types come from the manifest when there is one, and an admin's
 * overrides are applied on top. Hidden workflows are left out unless asked for.
 */
export function getCatalog({ includeHidden = false } = {}): WorkflowCatalogEntry[] {
  return listRuntimeWorkflows()
    .map((workflow) => entryFor(workflow, cached))
    .filter((entry) => includeHidden || !entry.hidden)
}

/** The named types discovery found, for checking edited schemas against. */
export const getDiscoveredDefinitions = (): Record<string, JsonSchema> =>
  cached?.definitions ?? {}

function referencedDefinitions(
  roots: (JsonSchema | null)[],
  all: Record<string, JsonSchema>
): Record<string, JsonSchema> {
  const used: Record<string, JsonSchema> = {}
  const visit = (node: unknown) => {
    if (Array.isArray(node)) {
      node.forEach(visit)
    } else if (node && typeof node === "object") {
      for (const [key, value] of Object.entries(node)) {
        if (key === "$ref" && typeof value === "string") {
          const name = value.replace("#/definitions/", "")
          if (!(name in used) && all[name]) {
            used[name] = all[name]
            visit(all[name])
          }
        } else {
          visit(value)
        }
      }
    }
  }
  roots.forEach(visit)
  return used
}

export function getWorkflowDetail(id: string): WorkflowCatalogDetail | undefined {
  const runtime = listRuntimeWorkflows().find((workflow) => workflow.id === id)
  if (!runtime) {
    return undefined
  }
  const typed = cached?.workflows[id]
  const override = getOverride(id) ?? null

  const preset = workflowPreset(id)
  const original = preset?.input ?? typed?.input ?? null
  const root = typeof original?.$ref === "string" ? cached?.definitions[original.$ref.replace("#/definitions/", "")] : original
  const discoveredInput = preset?.inputProperties && root?.type === "object"
    ? { ...root, properties: { ...(root.properties as Record<string, JsonSchema>), ...preset.inputProperties } }
    : original
  const discoveredOutput = preset?.output ?? typed?.output ?? null
  const input = override?.input ?? discoveredInput
  const output = override?.output ?? discoveredOutput
  const all = { ...(cached?.definitions ?? {}), ...(preset?.definitions ?? {}), ...(override?.definitions ?? {}) }

  return {
    ...entryFor(runtime, cached),
    input,
    output,
    definitions: referencedDefinitions([input, output], all),
    discovered: {
      input: discoveredInput,
      output: discoveredOutput,
      definitions: referencedDefinitions(
        [discoveredInput, discoveredOutput],
        { ...(cached?.definitions ?? {}), ...(preset?.definitions ?? {}) }
      ),
    },
    override,
  }
}

/**
 * Problems in the parameters of a `workflow:<id>` node, judged against the
 * workflow's input type. Empty when the workflow has no known types.
 */
export function validateWorkflowParameters(
  workflowId: string,
  parameters: unknown
): string[] {
  const detail = getWorkflowDetail(workflowId)
  if (!detail?.input) {
    return []
  }
  return validateAgainstSchema(parameters ?? {}, detail.input, detail.definitions, "parameters")
}
