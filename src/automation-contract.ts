import type { AutomationGraph } from "./types"
import type { JsonSchema } from "./discovery/schema"
import { checkSchemaDefinition } from "./discovery/schema-definition"
import { validateAgainstSchema } from "./discovery/validate-input"

export type Contract = {
  reusable?: boolean
  allowed_parents?: string[]
  input?: JsonSchema
  output?: JsonSchema
}

export function contractOf(graph?: AutomationGraph): Contract {
  return (graph?.nodes?.find((n) => n.type === "trigger")?.parameters?.contract ?? {}) as Contract
}

export function contractProblems(graph: AutomationGraph): string[] {
  const spec = contractOf(graph)
  const errors: string[] = []
  if (typeof spec !== "object" || Array.isArray(spec)) return ["Trigger contract must be an object"]
  if (spec.reusable !== undefined && typeof spec.reusable !== "boolean")
    errors.push("Reusable must be a boolean")
  if (
    spec.allowed_parents !== undefined &&
    (!Array.isArray(spec.allowed_parents) ||
      spec.allowed_parents.some((id) => typeof id !== "string" || !id.trim()))
  )
    errors.push("Allowed parents must be automation IDs")
  for (const key of ["input", "output"] as const) {
    if (spec[key] !== undefined) errors.push(...checkSchemaDefinition(spec[key], {}, key))
  }
  if (spec.output && !graph.nodes.some((n) => n.type === "return_data"))
    errors.push("Add a Return Data node to provide the declared output")
  for (const n of graph.nodes.filter((n) => n.type === "return_data")) {
    if (graph.connections.some((c) => c.source === n.id)) errors.push("Return Data must end its branch")
    if (n.on_error && n.on_error !== "stop") errors.push("Return Data must stop on errors")
    if (spec.output && n.parameters?.value !== undefined)
      errors.push(...validateAgainstSchema(n.parameters.value, spec.output, {}, n.name))
  }
  return errors
}

export function assertCaller(graph: AutomationGraph, parent?: string) {
  const spec = contractOf(graph)
  if (spec.reusable === false) throw new Error("This automation is private and cannot be called")
  if (spec.allowed_parents && (!parent || !spec.allowed_parents.includes(parent)))
    throw new Error("This parent is not permitted to call the automation")
}

export function checkValue(graph: AutomationGraph, key: "input" | "output", value: unknown, resolved = true) {
  const schema = contractOf(graph)[key]
  if (!schema) return
  const problems = validateAgainstSchema(value, schema, {}, key, 0, resolved)
  if (problems.length) throw new Error(problems.join("\n"))
}
