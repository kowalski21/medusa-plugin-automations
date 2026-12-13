import { JsonSchema } from "./schema"

const MAX_DEPTH = 12

const isExpression = (value: unknown): boolean =>
  typeof value === "string" && value.charAt(0) === "="

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

function matchesType(type: string, value: unknown): boolean {
  switch (type) {
    case "string":
      return typeof value === "string"
    case "number":
    case "integer":
      return (type !== "integer" || Number.isInteger(value)) && typeof value === "number" && Number.isFinite(value)
    case "boolean":
      return typeof value === "boolean"
    case "null":
      return value === null
    case "array":
      return Array.isArray(value)
    case "object":
      return isObject(value)
    default:
      return true
  }
}

/**
 * Checks a value against a schema made by discovery. Returns one message per
 * problem, each starting with the path (`customersData[0].email`).
 *
 * It is meant to catch mistakes when an automation is saved, so it is
 * lenient where it cannot know better: an expression (`"=..."`) is accepted
 * anywhere, because its value only exists at run time.
 */
export function validateAgainstSchema(
  value: unknown,
  schema: JsonSchema,
  definitions: Record<string, JsonSchema>,
  path = "input",
  depth = 0,
  resolved = false
): string[] {
  if (depth > MAX_DEPTH || (!resolved && isExpression(value))) {
    return []
  }

  if (typeof schema.$ref === "string") {
    const target = definitions[schema.$ref.replace("#/definitions/", "")]
    return target ? validateAgainstSchema(value, target, definitions, path, depth + 1, resolved) : []
  }

  if (Array.isArray(schema.anyOf)) {
    const options = schema.anyOf as JsonSchema[]
    const failures = options.map((option) =>
      validateAgainstSchema(value, option, definitions, path, depth + 1, resolved)
    )
    if (failures.some((errors) => errors.length === 0)) {
      return []
    }
    // all options are plain types: name them
    if (options.every((option) => typeof option.type === "string" && Object.keys(option).length === 1)) {
      return [`${path}: expected ${options.map((option) => option.type).join(" or ")}`]
    }
    // when one option is the right kind of value, its errors are the useful ones
    const closest = failures.find((_, index) => {
      const type = options[index].type
      return typeof type === "string" && matchesType(type, value) && type !== "null"
    })
    return closest ?? [`${path}: does not match any of the allowed types`]
  }

  if ("const" in schema) {
    return value === schema.const ? [] : [`${path}: must be ${JSON.stringify(schema.const)}`]
  }
  if (Array.isArray(schema.enum)) {
    return schema.enum.includes(value)
      ? []
      : [`${path}: must be one of ${schema.enum.map((v) => JSON.stringify(v)).join(", ")}`]
  }

  const types = Array.isArray(schema.type) ? (schema.type as string[]) : schema.type ? [schema.type as string] : []
  if (types.length && !types.some((type) => matchesType(type, value))) {
    return [`${path}: expected ${types.join(" or ")}`]
  }

  const errors: string[] = []
  if (typeof value === "string" && typeof schema.minLength === "number" && value.length < schema.minLength) errors.push(`${path}: minimum length is ${schema.minLength}`)
  if (typeof value === "number") {
    if (typeof schema.minimum === "number" && value < schema.minimum) errors.push(`${path}: minimum is ${schema.minimum}`)
    if (typeof schema.maximum === "number" && value > schema.maximum) errors.push(`${path}: maximum is ${schema.maximum}`)
  }
  if (Array.isArray(value) && typeof schema.minItems === "number" && value.length < schema.minItems) errors.push(`${path}: expected at least ${schema.minItems} items`)

  if (Array.isArray(value) && schema.items) {
    if (Array.isArray(schema.items)) {
      ;(schema.items as JsonSchema[]).forEach((item, index) =>
        errors.push(...validateAgainstSchema(value[index], item, definitions, `${path}[${index}]`, depth + 1, resolved))
      )
    } else {
      value.forEach((item, index) =>
        errors.push(
          ...validateAgainstSchema(item, schema.items as JsonSchema, definitions, `${path}[${index}]`, depth + 1, resolved)
        )
      )
    }
  }

  if (isObject(value)) {
    const properties = schema.properties as Record<string, JsonSchema> | undefined

    for (const name of (schema.required as string[] | undefined) ?? []) {
      if (value[name] === undefined) {
        errors.push(`${path}.${name}: is required`)
      }
    }

    if (properties && !schema["x-truncated"]) {
      for (const [name, item] of Object.entries(value)) {
        if (item === undefined) {
          continue
        }
        if (!(name in properties)) {
          if (schema.additionalProperties === undefined || schema.additionalProperties === false) {
            errors.push(`${path}.${name}: is not a known field`)
          }
          continue
        }
        errors.push(...validateAgainstSchema(item, properties[name], definitions, `${path}.${name}`, depth + 1, resolved))
      }
    } else if (schema.additionalProperties && typeof schema.additionalProperties === "object") {
      for (const [name, item] of Object.entries(value)) {
        errors.push(
          ...validateAgainstSchema(item, schema.additionalProperties as JsonSchema, definitions, `${path}.${name}`, depth + 1, resolved)
        )
      }
    }
  }

  return errors
}
