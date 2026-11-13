import { ExpressionError } from "./errors"

export type EvaluationLimits = {
  /** Maximum number of evaluated syntax nodes per expression. */
  maxSteps: number
  /** Maximum nesting of function calls. */
  maxCallDepth: number
  /** Maximum length of any string an expression produces. */
  maxStringLength: number
  /** Maximum length of any array an expression produces. */
  maxArrayLength: number
}

export const DEFAULT_LIMITS: EvaluationLimits = {
  maxSteps: 50_000,
  maxCallDepth: 64,
  maxStringLength: 100_000,
  maxArrayLength: 10_000,
}

/** Property names that are never readable or writable from an expression. */
const BLOCKED_KEYS = new Set(["__proto__", "constructor", "prototype"])

/**
 * Functions an expression is allowed to call: the built-ins registered by
 * this package, functions the host put in the context through
 * `safeFunction`, and arrow functions created by the interpreter itself.
 * Any other function value is uncallable.
 */
const SAFE_FUNCTIONS = new WeakSet<Function>()

/** Null-prototype containers such as `Math` and `JSON`. */
const NAMESPACES = new WeakSet<object>()

export function safeFunction<T extends Function>(fn: T): T {
  SAFE_FUNCTIONS.add(fn)
  return fn
}

export function isSafeFunction(value: unknown): value is Function {
  return typeof value === "function" && SAFE_FUNCTIONS.has(value)
}

export function namespace(members: Record<string, unknown>): object {
  const target = Object.create(null)
  for (const [key, value] of Object.entries(members)) {
    target[key] = typeof value === "function" ? safeFunction(value) : value
  }
  NAMESPACES.add(target)
  return Object.freeze(target)
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return false
  }
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

export function assertKeyAllowed(key: string): void {
  if (BLOCKED_KEYS.has(key)) {
    throw new ExpressionError(`Access to "${key}" is not allowed`)
  }
}

export function toPropertyKey(value: unknown): string {
  if (typeof value === "string") {
    return value
  }
  if (typeof value === "number") {
    return String(value)
  }
  throw new ExpressionError("Property names must be strings or numbers")
}

/**
 * Reads a property. Only own properties of plain data are visible: nothing
 * inherited from a prototype can be reached, which is what keeps expressions
 * away from `constructor`, `Function` and the rest of the host realm.
 */
export function readProperty(target: unknown, key: string): unknown {
  assertKeyAllowed(key)

  if (typeof target === "string") {
    if (key === "length") {
      return target.length
    }
    return isArrayIndex(key) ? target[Number(key)] : undefined
  }

  if (Array.isArray(target)) {
    if (key === "length") {
      return target.length
    }
    return isArrayIndex(key) && Object.hasOwn(target, key)
      ? target[Number(key)]
      : undefined
  }

  if (isPlainObject(target) || (isObject(target) && NAMESPACES.has(target))) {
    return Object.hasOwn(target, key)
      ? (target as Record<string, unknown>)[key]
      : undefined
  }

  // numbers, booleans, functions and non-plain host objects expose nothing
  return undefined
}

function isObject(value: unknown): value is object {
  return typeof value === "object" && value !== null
}

function isArrayIndex(key: string): boolean {
  return /^(0|[1-9]\d*)$/.test(key)
}

export function isPrimitive(
  value: unknown
): value is string | number | boolean | null | undefined {
  return value === null || (typeof value !== "object" && typeof value !== "function")
}

/** Throws when a produced value is larger than the limits allow. */
export function checkSize<T>(value: T, limits: EvaluationLimits): T {
  if (typeof value === "string") {
    if (value.length > limits.maxStringLength) {
      throw new ExpressionError(
        `Expression produced a string longer than ${limits.maxStringLength} characters`
      )
    }
  } else if (Array.isArray(value) && value.length > limits.maxArrayLength) {
    throw new ExpressionError(
      `Expression produced an array longer than ${limits.maxArrayLength} items`
    )
  }
  return value
}

/** String form used by template text and `String()`. */
export function stringify(value: unknown): string {
  if (typeof value === "string") {
    return value
  }
  if (value === null || value === undefined) {
    return ""
  }
  if (typeof value === "function") {
    return ""
  }
  if (typeof value === "object") {
    return JSON.stringify(value) ?? ""
  }
  return String(value)
}
