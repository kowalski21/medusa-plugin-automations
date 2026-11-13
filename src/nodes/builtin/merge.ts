import { MedusaError } from "@medusajs/framework/utils"
import type { NodeDefinition } from "../registry"
import { getPath, isObject } from "./list-helpers"

type MergeParameters = { mode?: string; field?: string; join?: string }

const asList = (value: unknown): unknown[] => (Array.isArray(value) ? value : [value])
const combine = (a: unknown, b: unknown) => (isObject(a) && isObject(b) ? { ...a, ...b } : [a, b])

function joinByField(left: unknown[], right: unknown[], field: string, join: string): unknown[] {
  const keyOf = (item: unknown) => JSON.stringify(getPath(item, field) ?? null)
  const byKey = new Map<string, unknown[]>()
  for (const item of right) byKey.set(keyOf(item), [...(byKey.get(keyOf(item)) ?? []), item])

  const out: unknown[] = []
  const used = new Set<string>()
  for (const item of left) {
    const matches = byKey.get(keyOf(item))
    if (matches) {
      used.add(keyOf(item))
      for (const match of matches) out.push(combine(item, match))
    } else if (join !== "inner") {
      out.push(item)
    }
  }
  if (join === "outer") for (const [key, items] of byKey) if (!used.has(key)) out.push(...items)
  return out
}

/** Joins what several branches produced. */
export const mergeNode: NodeDefinition<MergeParameters> = {
  type: "merge",
  label: "Merge",
  description:
    "Waits for the nodes that connect to it and joins what they made: append their lists, merge their objects, pair them by position, or join lists on a field. A branch that was not taken does not hold it up.",
  joins: true,
  parameters: {
    type: "object",
    properties: {
      mode: {
        enum: ["append", "merge_objects", "by_position", "by_field"],
        description:
          "append: one list of everything. merge_objects: one object, later ones win. by_position: the first items together, the second items together… by_field: join lists on a field.",
      },
      field: { type: "string", description: "by_field: the field both lists share, such as customer_id." },
      join: { enum: ["inner", "left", "outer"], description: "by_field: inner keeps only matches (default), left keeps every item of the first input, outer keeps everything." },
    },
  },
  check: ({ mode, field }) => (mode === "by_field" && !field ? ["parameters.field: name the field to join on"] : []),
  execute: ({ parameters, inputs, input }) => {
    const values = (inputs?.length ? inputs : [{ node_id: "", node_name: "", output: input, branch: "main" }]).map((i) => i.output)
    const mode = parameters.mode ?? "append"

    switch (mode) {
      case "append":
        return { output: values.flatMap(asList), logs: [`merged ${values.length} input${values.length === 1 ? "" : "s"}`] }
      case "merge_objects":
        return { output: Object.assign({}, ...values.map((v) => (isObject(v) ? v : { value: v }))) }
      case "by_position": {
        const lists = values.map(asList)
        const length = Math.max(...lists.map((l) => l.length))
        const output = Array.from({ length }, (_, i) => lists.map((l) => l[i]).filter((v) => v !== undefined).reduce((a: unknown, b: unknown) => combine(a, b)))
        return { output }
      }
      case "by_field": {
        const field = parameters.field
        if (!field) throw new MedusaError(MedusaError.Types.INVALID_DATA, "merge: name the field to join on")
        const output = values.map(asList).reduce((left, right) => joinByField(left, right, field, parameters.join ?? "inner"))
        return { output }
      }
      default:
        throw new MedusaError(MedusaError.Types.INVALID_DATA, `merge: unknown mode "${mode}"`)
    }
  },
}
