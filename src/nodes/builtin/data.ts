import { MedusaError } from "@medusajs/framework/utils"
import type { NodeDefinition } from "../registry"
import { MAX_ITEMS, compareValues, getPath, isObject, listFrom, toNumber } from "./list-helpers"

const ITEMS = {
  description: "The list to work on, such as ={{ $json.items }}. Leave empty to use the list that reached this node.",
}

const evaluator = (args: { evaluate?: (e: unknown, s?: Record<string, unknown>) => unknown }) =>
  args.evaluate ?? ((expression: unknown) => expression)

/** Keeps the items for which a condition is true. `$item` is the item, `$index` its place. */
export const filterNode: NodeDefinition<{ items?: unknown; condition?: unknown; keep?: string }> = {
  type: "filter",
  label: "Filter",
  description: "Keeps the items of a list that match a condition. In the condition, $item is the item and $index its place.",
  deferred: ["condition"],
  parameters: {
    type: "object",
    required: ["condition"],
    properties: {
      items: ITEMS,
      condition: { description: "True for the items to keep, such as ={{ $item.total > 100 }}." },
      keep: { enum: ["matching", "not_matching"], description: "Keep the items that match (default) or the ones that do not." },
    },
  },
  execute: (args) => {
    const evaluate = evaluator(args)
    const list = listFrom("filter", args.parameters.items, args.input)
    const wanted = args.parameters.keep !== "not_matching"
    const kept = list.filter((item, index) => Boolean(evaluate(args.parameters.condition, { $item: item, $index: index })) === wanted)
    return { output: kept, logs: [`kept ${kept.length} of ${list.length}`] }
  },
}

/** Orders a list by a field, or by an expression evaluated for each item. */
export const sortNode: NodeDefinition<{ items?: unknown; by?: string; order?: string }> = {
  type: "sort",
  label: "Sort",
  description: "Orders a list by a field (total, customer.name) or by an expression such as ={{ $item.total * $item.quantity }}. Equal items keep their order.",
  deferred: ["by"],
  parameters: {
    type: "object",
    properties: {
      items: ITEMS,
      by: { type: "string", description: "A field of each item, or an expression using $item. Empty sorts the items themselves." },
      order: { enum: ["asc", "desc"], description: "Smallest first (asc, the default) or largest first." },
    },
  },
  execute: (args) => {
    const evaluate = evaluator(args)
    const list = listFrom("sort", args.parameters.items, args.input)
    const by = args.parameters.by
    const keyed = list.map((item, index) => ({
      item,
      key:
        typeof by === "string" && by.startsWith("=")
          ? evaluate(by, { $item: item, $index: index })
          : typeof by === "string" && by
            ? getPath(item, by)
            : item,
    }))
    const direction = args.parameters.order === "desc" ? -1 : 1
    // missing values stay last in either direction
    keyed.sort((a, b) => {
      const missing = (v: unknown) => v === null || v === undefined
      if (missing(a.key) || missing(b.key)) return Number(missing(a.key)) - Number(missing(b.key))
      return direction * compareValues(a.key, b.key)
    })
    return { output: keyed.map((k) => k.item) }
  },
}

/** The first or the last few items of a list. */
export const limitNode: NodeDefinition<{ items?: unknown; count?: number; skip?: number; from?: string }> = {
  type: "limit",
  label: "Limit",
  description: "Keeps the first N items of a list, or the last N, after skipping some.",
  parameters: {
    type: "object",
    required: ["count"],
    properties: {
      items: ITEMS,
      count: { type: "number", description: "How many items to keep." },
      skip: { type: "number", description: "How many to leave out first (default 0)." },
      from: { enum: ["start", "end"], description: "Count from the start of the list (default) or from its end." },
    },
  },
  check: ({ count, skip }) => {
    const problems: string[] = []
    if (typeof count === "number" && (!Number.isInteger(count) || count < 0)) problems.push("parameters.count: use a whole number, 0 or more")
    if (typeof skip === "number" && (!Number.isInteger(skip) || skip < 0)) problems.push("parameters.skip: use a whole number, 0 or more")
    return problems
  },
  execute: ({ parameters, input }) => {
    const list = listFrom("limit", parameters.items, input)
    const count = Number(parameters.count)
    const skip = Number(parameters.skip ?? 0)
    if (!Number.isInteger(count) || count < 0 || !Number.isInteger(skip) || skip < 0) {
      throw new MedusaError(MedusaError.Types.INVALID_DATA, "limit: count and skip must be whole numbers, 0 or more")
    }
    const end = parameters.from === "end" ? Math.max(0, list.length - skip) : undefined
    const output = end !== undefined ? list.slice(Math.max(0, end - count), end) : list.slice(skip, skip + count)
    return { output }
  },
}

type Operation = { op?: string; field?: string; as?: string }
const OPS = ["count", "sum", "avg", "min", "max", "first", "last", "list", "unique"]

function aggregateGroup(items: unknown[], operations: Operation[]): Record<string, unknown> {
  const result: Record<string, unknown> = {}
  for (const { op, field, as } of operations) {
    const values = items.map((item) => (field ? getPath(item, field) : item))
    const numbers = values.map(toNumber).filter((n): n is number => n !== undefined)
    const name = as?.trim() || (field ? `${op}_${field.replace(/\./g, "_")}` : String(op))
    switch (op) {
      case "count": result[name] = field ? values.filter((v) => v !== undefined && v !== null).length : items.length; break
      case "sum": result[name] = numbers.reduce((a, b) => a + b, 0); break
      case "avg": result[name] = numbers.length ? numbers.reduce((a, b) => a + b, 0) / numbers.length : null; break
      case "min": result[name] = numbers.length ? Math.min(...numbers) : null; break
      case "max": result[name] = numbers.length ? Math.max(...numbers) : null; break
      case "first": result[name] = values[0] ?? null; break
      case "last": result[name] = values[values.length - 1] ?? null; break
      case "list": result[name] = values; break
      case "unique": result[name] = [...new Map(values.map((v) => [JSON.stringify(v), v])).values()]; break
    }
  }
  return result
}

/** Boils a list down to numbers and lists, for the whole list or for each group. */
export const aggregateNode: NodeDefinition<{ items?: unknown; group_by?: string; operations?: Operation[] }> = {
  type: "aggregate",
  label: "Aggregate",
  description: "Counts, sums, averages and collects the fields of a list, for all of it or for each group (group by a field).",
  parameters: {
    type: "object",
    required: ["operations"],
    properties: {
      items: ITEMS,
      group_by: { type: "string", description: "A field to group by, such as customer_id. Empty aggregates the whole list into one object; with a field the output is a list with one object per group, holding the group's `key`." },
      operations: {
        type: "array",
        description: "What to work out. Each one reads a field of every item.",
        items: {
          type: "object",
          required: ["op"],
          properties: {
            op: { enum: OPS, description: "count, sum, avg, min, max, first, last, list (all values) or unique (distinct values)." },
            field: { type: "string", description: "The field to read, such as total or customer.email. Empty reads the item itself; count then counts the items." },
            as: { type: "string", description: "The name of the result. Defaults to op_field." },
          },
        },
      },
    },
  },
  check: ({ operations }) => {
    if (typeof operations === "string") return []
    if (!Array.isArray(operations) || !operations.length) return ["add at least one operation"]
    return operations.flatMap((o, i) => (OPS.includes(String(o?.op)) ? [] : [`parameters.operations[${i}].op: choose one of ${OPS.join(", ")}`]))
  },
  execute: ({ parameters, input }) => {
    const list = listFrom("aggregate", parameters.items, input)
    if (list.length > MAX_ITEMS) throw new MedusaError(MedusaError.Types.INVALID_DATA, `aggregate: lists are limited to ${MAX_ITEMS} items`)
    const operations = Array.isArray(parameters.operations) && parameters.operations.length ? parameters.operations : [{ op: "count", as: "count" }]
    for (const o of operations) {
      if (!OPS.includes(String(o?.op))) throw new MedusaError(MedusaError.Types.INVALID_DATA, `aggregate: unknown operation "${String(o?.op)}"`)
    }
    if (!parameters.group_by) return { output: aggregateGroup(list, operations) }

    const groups = new Map<string, { key: unknown; items: unknown[] }>()
    for (const item of list) {
      const key = getPath(item, parameters.group_by) ?? null
      const id = JSON.stringify(key)
      const group = groups.get(id) ?? { key, items: [] }
      group.items.push(item)
      groups.set(id, group)
    }
    return { output: [...groups.values()].map((g) => ({ key: g.key, ...aggregateGroup(g.items, operations) })) }
  },
}

/** Turns the list inside an object into the list itself, optionally keeping fields of the object on each item. */
export const splitOutNode: NodeDefinition<{ field?: string; include?: string[] }> = {
  type: "split_out",
  label: "Split out",
  description: "Takes the list that is inside the data (an order's items) and passes it on as the list, optionally copying fields of the parent (the order's id) onto every item.",
  parameters: {
    type: "object",
    properties: {
      field: { type: "string", description: "Where the list is, such as items or order.items. Empty uses the data itself." },
      include: { type: "array", items: { type: "string" }, description: "Fields of the parent to copy onto each item, such as id or customer.email. The last part of the name is used." },
    },
  },
  execute: ({ parameters, input }) => {
    const field = parameters.field?.trim() ?? ""
    const list = field ? getPath(input, field) : input
    if (!Array.isArray(list)) {
      throw new MedusaError(MedusaError.Types.INVALID_DATA, `split_out: ${field ? `"${field}" is not a list in the data` : "the data is not a list"}`)
    }
    const include = (Array.isArray(parameters.include) ? parameters.include : []).filter((p) => typeof p === "string" && p)
    if (!include.length) return { output: list, logs: [`split out ${list.length} items`] }
    const copied = Object.fromEntries(include.map((path) => [path.split(".").pop()!, getPath(input, path)]))
    return {
      output: list.map((item) => ({ ...(isObject(item) ? item : { value: item }), ...copied })),
      logs: [`split out ${list.length} items`],
    }
  },
}

/** JSON with object keys in a fixed order, so equal values give equal text. */
function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`
  if (isObject(value)) return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${stable(value[k])}`).join(",")}}`
  return JSON.stringify(value) ?? "null"
}

/** Drops repeated items, judged by some fields or by the whole item. */
export const removeDuplicatesNode: NodeDefinition<{ items?: unknown; fields?: string[]; keep?: string }> = {
  type: "remove_duplicates",
  label: "Remove duplicates",
  description: "Keeps one item of each kind in a list. Items are the same when the chosen fields are equal, or when the whole item is, and the order of the list is kept.",
  parameters: {
    type: "object",
    properties: {
      items: ITEMS,
      fields: { type: "array", items: { type: "string" }, description: "The fields that make two items the same, such as email or customer.id. Empty compares the whole item." },
      keep: { enum: ["first", "last"], description: "Which of the repeated items stays: the first (default) or the last." },
    },
  },
  execute: ({ parameters, input }) => {
    const list = listFrom("remove_duplicates", parameters.items, input)
    const fields = (Array.isArray(parameters.fields) ? parameters.fields : []).filter((f) => typeof f === "string" && f)
    const keyOf = (item: unknown) => stable(fields.length ? fields.map((f) => getPath(item, f)) : item)
    const kept = new Map<string, unknown>()
    for (const item of list) {
      const key = keyOf(item)
      // a Map keeps the place of the first time a key was seen, so "last" swaps only the item
      if (parameters.keep === "last" || !kept.has(key)) kept.set(key, item)
    }
    const output = [...kept.values()]
    return { output, logs: [`removed ${list.length - output.length} of ${list.length} items`] }
  },
}

/** Splits two lists by a key into what is only in one, what is in both and equal, and what is in both and different. */
export const compareDatasetsNode: NodeDefinition<{ a?: unknown; b?: unknown; key?: string; fields?: string[] }> = {
  type: "compare_datasets",
  label: "Compare datasets",
  description: "Compares list A with list B by a key. Gives what is only in A, only in B, in both and the same, and in both but different (with both versions).",
  parameters: {
    type: "object",
    required: ["key", "b"],
    properties: {
      a: { description: "The first list, such as ={{ $json.local }}. Empty uses the list that reached this node." },
      b: { description: "The second list, such as ={{ $('Fetch remote').json }}." },
      key: { type: "string", description: "The field that identifies an item in both lists, such as id or sku." },
      fields: { type: "array", items: { type: "string" }, description: "The fields to compare for differences. Empty compares the whole item." },
    },
  },
  check: ({ key }) => (typeof key === "string" && !key.trim() ? ["parameters.key: say which field identifies an item"] : []),
  execute: ({ parameters, input }) => {
    const key = parameters.key?.trim()
    if (!key) throw new MedusaError(MedusaError.Types.INVALID_DATA, "compare_datasets: key is needed")
    if (parameters.b === undefined || parameters.b === null || parameters.b === "") {
      throw new MedusaError(MedusaError.Types.INVALID_DATA, "compare_datasets: list B is needed")
    }
    const a = listFrom("compare_datasets", parameters.a, input)
    const b = listFrom("compare_datasets (B)", parameters.b, undefined)
    const fields = (Array.isArray(parameters.fields) ? parameters.fields : []).filter((f) => typeof f === "string" && f)
    const signature = (item: unknown) => stable(fields.length ? fields.map((f) => getPath(item, f)) : item)
    const index = (list: unknown[], name: string) => {
      const map = new Map<string, unknown>()
      for (const item of list) {
        const id = getPath(item, key)
        if (id === undefined || id === null) throw new MedusaError(MedusaError.Types.INVALID_DATA, `compare_datasets: an item of ${name} has no "${key}"`)
        const text = stable(id)
        if (map.has(text)) throw new MedusaError(MedusaError.Types.INVALID_DATA, `compare_datasets: ${name} has "${key}" ${text} more than once; remove duplicates first`)
        map.set(text, item)
      }
      return map
    }
    const left = index(a, "A")
    const right = index(b, "B")
    const only_a: unknown[] = []
    const same: unknown[] = []
    const different: { key: unknown; a: unknown; b: unknown }[] = []
    for (const [id, item] of left) {
      if (!right.has(id)) only_a.push(item)
      else if (signature(item) === signature(right.get(id))) same.push(item)
      else different.push({ key: getPath(item, key), a: item, b: right.get(id) })
    }
    const only_b = [...right].filter(([id]) => !left.has(id)).map(([, item]) => item)
    return {
      output: { only_a, only_b, same, different },
      logs: [`only in A ${only_a.length}, only in B ${only_b.length}, same ${same.length}, different ${different.length}`],
    }
  },
}
