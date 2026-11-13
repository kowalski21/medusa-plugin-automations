import { ExpressionError } from "./errors"
import { copyEntries } from "./methods"
import {
  isPlainObject,
  isPrimitive,
  namespace,
  safeFunction,
  stringify,
  toPropertyKey,
} from "./safety"

function plainObject(value: unknown, name: string): Record<string, unknown> {
  if (!isPlainObject(value)) {
    throw new ExpressionError(`${name} expects an object`)
  }
  return value
}

function isEmpty(value: unknown): boolean {
  return (
    value === null ||
    value === undefined ||
    value === "" ||
    (Array.isArray(value) && value.length === 0) ||
    (isPlainObject(value) && Object.keys(value).length === 0)
  )
}

/**
 * Names every expression can use in addition to its context. Like the method
 * tables, this is an allowlist: nothing else from the host is reachable.
 */
export const GLOBALS: Record<string, unknown> = Object.freeze({
  Math: namespace({
    PI: Math.PI,
    E: Math.E,
    abs: (value: unknown) => Math.abs(value as number),
    ceil: (value: unknown) => Math.ceil(value as number),
    floor: (value: unknown) => Math.floor(value as number),
    round: (value: unknown) => Math.round(value as number),
    trunc: (value: unknown) => Math.trunc(value as number),
    sign: (value: unknown) => Math.sign(value as number),
    sqrt: (value: unknown) => Math.sqrt(value as number),
    pow: (base: unknown, exponent: unknown) =>
      Math.pow(base as number, exponent as number),
    min: (...values: unknown[]) => Math.min(...values.filter(isPrimitive).map(Number)),
    max: (...values: unknown[]) => Math.max(...values.filter(isPrimitive).map(Number)),
    random: () => Math.random(),
  }),

  JSON: namespace({
    parse: (text: unknown) => {
      if (typeof text !== "string") {
        throw new ExpressionError("JSON.parse expects a string")
      }
      try {
        return JSON.parse(text)
      } catch {
        throw new ExpressionError("JSON.parse: the string is not valid JSON")
      }
    },
    stringify: (value: unknown, _replacer?: unknown, indent?: unknown) =>
      JSON.stringify(
        value,
        null,
        typeof indent === "number" ? Math.min(Math.max(indent, 0), 10) : undefined
      ),
  }),

  Object: namespace({
    keys: (value: unknown) => Object.keys(plainObject(value, "Object.keys")),
    values: (value: unknown) => Object.values(plainObject(value, "Object.values")),
    entries: (value: unknown) =>
      Object.entries(plainObject(value, "Object.entries")),
    fromEntries: (entries: unknown) => {
      if (!Array.isArray(entries)) {
        throw new ExpressionError("Object.fromEntries expects an array")
      }
      return copyEntries(
        entries.map((entry): [string, unknown] => {
          if (!Array.isArray(entry)) {
            throw new ExpressionError(
              "Object.fromEntries expects an array of [key, value] pairs"
            )
          }
          return [toPropertyKey(entry[0]), entry[1]]
        })
      )
    },
  }),

  Array: namespace({
    isArray: (value: unknown) => Array.isArray(value),
  }),

  Number: safeFunction((value: unknown) =>
    isPrimitive(value) ? Number(value) : NaN
  ),
  String: safeFunction((value: unknown) => stringify(value)),
  Boolean: safeFunction((value: unknown) => Boolean(value)),
  parseInt: safeFunction((value: unknown, radix?: unknown) =>
    parseInt(stringify(value), typeof radix === "number" ? radix : 10)
  ),
  parseFloat: safeFunction((value: unknown) => parseFloat(stringify(value))),
  isNaN: safeFunction((value: unknown) =>
    isPrimitive(value) ? Number.isNaN(Number(value)) : true
  ),

  $if: safeFunction((condition: unknown, whenTrue: unknown, whenFalse: unknown) =>
    condition ? whenTrue : whenFalse
  ),
  $ifEmpty: safeFunction((value: unknown, fallback: unknown) =>
    isEmpty(value) ? fallback : value
  ),
})
