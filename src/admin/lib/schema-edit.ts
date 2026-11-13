import type { JsonSchema } from "./api"
import { describe, isObject, resolve, type Definitions } from "./schema-form"

export type PropertyKind = "string" | "number" | "boolean" | "object" | "array" | "any"

export const PROPERTY_KINDS: PropertyKind[] = ["string", "number", "boolean", "object", "array", "any"]

const clone = <T,>(value: T): T => structuredClone(value)

/**
 * The root of a schema as an inline object, so its fields can be edited in
 * place: a root that is a `$ref` is replaced by a copy of what it points to.
 * Anything that is not an object stays as it is.
 */
export function inlineRoot(schema: JsonSchema | null | undefined, definitions: Definitions): JsonSchema | null {
  if (!schema) return null
  const root = resolve(schema, definitions)
  return clone(root)
}

export const isEditableObject = (schema: JsonSchema | null | undefined): schema is JsonSchema =>
  Boolean(schema) && schema!.type === "object" && (schema!.properties === undefined || isObject(schema!.properties))

export const propertiesOf = (schema: JsonSchema): Record<string, JsonSchema> =>
  isObject(schema.properties) ? (schema.properties as Record<string, JsonSchema>) : {}

export const requiredOf = (schema: JsonSchema): string[] =>
  Array.isArray(schema.required) ? (schema.required as string[]) : []

/** A short name for what a field holds: `string`, `list of Customer`, `object`… */
export function summarize(schema: JsonSchema | undefined, definitions: Definitions): string {
  if (!schema) return "any"
  const ref = typeof schema.$ref === "string" ? schema.$ref.replace("#/definitions/", "") : null
  const { kind, schema: shape, nullable } = describe(schema, definitions)
  const suffix = nullable ? " or null" : ""
  switch (kind) {
    case "enum":
      return `one of ${(shape.enum as unknown[]).map(String).join(", ")}${suffix}`
    case "array":
      return `list of ${summarize(shape.items as JsonSchema, definitions)}${suffix}`
    case "object":
      return (ref ?? "object") + suffix
    case "map":
      return "key/value map" + suffix
    case "json":
      return "mixed"
    case "any":
      return Array.isArray(shape.anyOf) || Array.isArray(shape.type)
        ? [...(shape.anyOf ?? []).map((o: JsonSchema) => o.type), ...(Array.isArray(shape.type) ? shape.type : [])].filter(Boolean).join(" or ") + suffix
        : "any"
    default:
      return `${kind}${suffix}`
  }
}

const schemaFor = (kind: PropertyKind): JsonSchema => {
  switch (kind) {
    case "object":
      return { type: "object" }
    case "array":
      return { type: "array", items: {} }
    case "any":
      return {}
    default:
      return { type: kind }
  }
}

export function addProperty(schema: JsonSchema, name: string, kind: PropertyKind): JsonSchema {
  if (propertiesOf(schema)[name]) return schema
  return { ...schema, type: "object", properties: { ...propertiesOf(schema), [name]: schemaFor(kind) } }
}

export function removeProperty(schema: JsonSchema, name: string): JsonSchema {
  const { [name]: _gone, ...rest } = propertiesOf(schema)
  const required = requiredOf(schema).filter((n) => n !== name)
  const next: JsonSchema = { ...schema, properties: rest }
  if (required.length) next.required = required
  else delete next.required
  return next
}

export function setRequired(schema: JsonSchema, name: string, required: boolean): JsonSchema {
  const others = requiredOf(schema).filter((n) => n !== name)
  const list = required ? [...others, name] : others
  const next: JsonSchema = { ...schema }
  if (list.length) next.required = list
  else delete next.required
  return next
}

export function setDescription(schema: JsonSchema, name: string, description: string): JsonSchema {
  const property = propertiesOf(schema)[name]
  if (!property) return schema
  const updated = { ...property }
  if (description.trim()) updated.description = description
  else delete updated.description
  return { ...schema, properties: { ...propertiesOf(schema), [name]: updated } }
}

/** True when two schemas mean the same, whatever the key order. */
export function sameSchema(a: unknown, b: unknown): boolean {
  const canon = (v: unknown): unknown =>
    Array.isArray(v)
      ? v.map(canon)
      : isObject(v)
        ? Object.fromEntries(Object.entries(v).sort(([x], [y]) => x.localeCompare(y)).map(([k, x]) => [k, canon(x)]))
        : v
  return JSON.stringify(canon(a)) === JSON.stringify(canon(b))
}
