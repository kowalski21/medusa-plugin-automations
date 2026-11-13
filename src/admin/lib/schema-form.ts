import type { JsonSchema } from "./api"

export type Definitions = Record<string, JsonSchema>

export const isExpression = (value: unknown): value is string =>
  typeof value === "string" && value.startsWith("=")

export const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

/** Follows `$ref`s until the schema describes the value itself. */
export function resolve(schema: JsonSchema | undefined, definitions: Definitions): JsonSchema {
  let current = schema ?? {}
  for (let depth = 0; depth < 20 && typeof current.$ref === "string"; depth++) {
    const target = definitions[current.$ref.replace("#/definitions/", "")]
    if (!target) {
      return {}
    }
    // text next to a $ref (a field's description) is kept
    current = { ...target, ...(current.description ? { description: current.description } : {}) }
  }
  return current
}

export type FieldKind =
  | "string"
  | "number"
  | "boolean"
  | "enum"
  | "object"
  | "map"
  | "array"
  | "any"
  | "json"

export type Described = {
  kind: FieldKind
  schema: JsonSchema
  /** `anyOf: [null, X]` is shown as X, which can be cleared. */
  nullable: boolean
}

const types = (schema: JsonSchema): string[] =>
  Array.isArray(schema.type) ? schema.type : schema.type ? [schema.type] : []

/** Decides which control a schema gets. Anything unusual falls back to JSON. */
export function describe(input: JsonSchema | undefined, definitions: Definitions): Described {
  let schema = resolve(input, definitions)
  let nullable = false

  if (Array.isArray(schema.anyOf)) {
    const options = (schema.anyOf as JsonSchema[]).map((o) => resolve(o, definitions))
    const rest = options.filter((o) => !(o.type === "null" && Object.keys(o).length === 1))
    nullable = rest.length !== options.length
    if (rest.length === 1) {
      return { ...describe(rest[0], definitions), nullable }
    }
    // string | number | boolean: one text box, typed by what is written
    if (rest.every((o) => typeof o.type === "string" && ["string", "number", "boolean"].includes(o.type as string))) {
      return { kind: "any", schema: { ...schema, description: schema.description }, nullable }
    }
    return { kind: "json", schema, nullable }
  }

  if (Array.isArray(schema.enum)) {
    return { kind: "enum", schema, nullable }
  }
  if ("const" in schema) {
    return { kind: "enum", schema: { enum: [schema.const], description: schema.description }, nullable }
  }

  const t = types(schema)
  if (t.length === 0) {
    return { kind: "any", schema, nullable }
  }
  if (t.length > 1) {
    return { kind: t.every((x) => ["string", "number", "boolean", "null"].includes(x)) ? "any" : "json", schema, nullable: t.includes("null") }
  }

  switch (t[0]) {
    case "string":
      return { kind: "string", schema, nullable }
    case "number":
    case "integer":
      return { kind: "number", schema, nullable }
    case "boolean":
      return { kind: "boolean", schema, nullable }
    case "array":
      return { kind: Array.isArray(schema.items) ? "json" : "array", schema, nullable }
    case "object":
      if (isObject(schema.properties) && Object.keys(schema.properties).length) {
        return { kind: "object", schema, nullable }
      }
      return { kind: "map", schema, nullable }
    default:
      return { kind: "json", schema, nullable }
  }
}

/**
 * Text typed into a field that can hold anything: a number, true/false, null,
 * a list or an object when it reads as JSON, otherwise text. Put quotes around
 * it to force text, so "100" is the text 100 while 100 is the number. An
 * expression (`=...`) always stays text.
 */
export function parseLoose(text: string): unknown {
  if (text === "" || isExpression(text)) {
    return text
  }
  try {
    return JSON.parse(text)
  } catch {
    return text
  }
}

/** The text a loosely typed value is shown as; the inverse of parseLoose. */
export function showLoose(value: unknown): string {
  if (value === undefined) return ""
  if (typeof value === "string") {
    if (value === "" || isExpression(value)) return value
    // text that would read back as something else is shown in quotes
    try {
      JSON.parse(value)
      return JSON.stringify(value)
    } catch {
      return value
    }
  }
  return JSON.stringify(value)
}

/** What a loosely typed value is, for the hint under the field. */
export function looseType(value: unknown): "number" | "true/false" | "null" | "list" | "object" | "text" | "expression" | null {
  if (value === undefined || value === "") return null
  if (typeof value === "string") return isExpression(value) ? "expression" : "text"
  if (typeof value === "number") return "number"
  if (typeof value === "boolean") return "true/false"
  if (value === null) return "null"
  return Array.isArray(value) ? "list" : "object"
}

/** Switching a field to an expression keeps what it held; switching back drops the `=`. */
export function toExpression(value: unknown): string {
  return value === undefined || value === null ? "=" : `=${showLoose(value)}`
}

export function fromExpression(value: string, kind: FieldKind): unknown {
  const text = value.slice(1)
  if (text === "") return undefined
  if (kind === "string") return text
  return parseLoose(text)
}

/** An empty value for a newly added field. */
export function emptyValue(input: JsonSchema | undefined, definitions: Definitions): unknown {
  const { kind, schema } = describe(input, definitions)
  switch (kind) {
    case "object":
    case "map":
      return {}
    case "array":
      return []
    case "boolean":
      return false
    case "enum":
      return (schema.enum as unknown[])[0]
    case "number":
      return undefined
    default:
      return ""
  }
}

/** Removes the keys that hold nothing, so a cleared field is not saved as "". */
export function prune(value: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined))
}
