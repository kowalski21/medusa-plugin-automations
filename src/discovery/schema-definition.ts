import { JsonSchema } from "./schema"

const MAX_BYTES = 256 * 1024
const MAX_DEPTH = 24
const TYPES = new Set(["string", "number", "integer", "boolean", "null", "array", "object"])
/** Keywords the validator and the editor understand; anything else is a typo. */
const KEYWORDS = new Set([
  "type", "properties", "required", "items", "anyOf", "enum", "const", "$ref",
  "additionalProperties", "minItems", "format", "description", "title", "default",
])

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

/**
 * Checks that an edited schema only uses what the plugin understands, so a
 * mistake is reported when it is saved and not when an automation fails.
 * `definitions` are the named types `$ref`s may point to.
 */
export function checkSchemaDefinition(
  schema: unknown,
  definitions: Record<string, JsonSchema>,
  path = "schema"
): string[] {
  if (JSON.stringify(schema ?? null).length > MAX_BYTES) {
    return [`${path}: is larger than ${MAX_BYTES / 1024} KB`]
  }

  const errors: string[] = []

  const visit = (node: unknown, at: string, depth: number) => {
    if (depth > MAX_DEPTH) {
      errors.push(`${at}: is nested deeper than ${MAX_DEPTH} levels`)
      return
    }
    if (!isObject(node)) {
      errors.push(`${at}: must be an object`)
      return
    }

    for (const key of Object.keys(node)) {
      if (!KEYWORDS.has(key) && !key.startsWith("x-")) {
        errors.push(`${at}: unknown keyword "${key}"`)
      }
    }

    if ("type" in node) {
      const types = Array.isArray(node.type) ? node.type : [node.type]
      for (const type of types) {
        if (typeof type !== "string" || !TYPES.has(type)) {
          errors.push(`${at}.type: "${String(type)}" is not a JSON type`)
        }
      }
    }
    if ("$ref" in node) {
      const name = typeof node.$ref === "string" ? node.$ref.replace("#/definitions/", "") : ""
      if (!(name in definitions)) {
        errors.push(`${at}.$ref: "${String(node.$ref)}" does not exist in definitions`)
      }
    }
    if ("enum" in node && !Array.isArray(node.enum)) {
      errors.push(`${at}.enum: must be an array`)
    }

    if ("properties" in node) {
      if (!isObject(node.properties)) {
        errors.push(`${at}.properties: must be an object`)
      } else {
        for (const [name, item] of Object.entries(node.properties)) {
          visit(item, `${at}.properties.${name}`, depth + 1)
        }
      }
    }
    if ("required" in node) {
      const required = node.required
      if (!Array.isArray(required) || required.some((name) => typeof name !== "string")) {
        errors.push(`${at}.required: must be a list of field names`)
      } else if (isObject(node.properties)) {
        for (const name of required as string[]) {
          if (!(name in (node.properties as object))) {
            errors.push(`${at}.required: "${name}" is not in properties`)
          }
        }
      }
    }
    if ("items" in node) {
      if (Array.isArray(node.items)) {
        node.items.forEach((item, index) => visit(item, `${at}.items[${index}]`, depth + 1))
      } else {
        visit(node.items, `${at}.items`, depth + 1)
      }
    }
    if ("anyOf" in node) {
      if (!Array.isArray(node.anyOf) || node.anyOf.length === 0) {
        errors.push(`${at}.anyOf: must be a non-empty array`)
      } else {
        node.anyOf.forEach((option, index) => visit(option, `${at}.anyOf[${index}]`, depth + 1))
      }
    }
    if (isObject(node.additionalProperties)) {
      visit(node.additionalProperties, `${at}.additionalProperties`, depth + 1)
    }
  }

  visit(schema, path, 0)
  return errors
}

/** Checks a set of named types, each on its own. */
export function checkDefinitions(definitions: Record<string, JsonSchema>): string[] {
  return Object.entries(definitions).flatMap(([name, schema]) =>
    checkSchemaDefinition(schema, definitions, `definitions.${name}`)
  )
}
