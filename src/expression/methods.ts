import { ExpressionError } from "./errors"
import {
  EvaluationLimits,
  assertKeyAllowed,
  isPlainObject,
  isPrimitive,
  isSafeFunction,
  stringify,
} from "./safety"

/**
 * Methods callable on values, per value type. This is the complete list:
 * a method that is not in one of these tables does not exist as far as an
 * expression is concerned, whatever the underlying JavaScript value offers.
 */

type Method<T> = (self: T, args: unknown[], limits: EvaluationLimits) => unknown
type MethodTable<T> = Record<string, Method<T>>

// ------------------------------------------------------------ arguments

function str(value: unknown, name: string): string {
  if (typeof value !== "string") {
    throw new ExpressionError(`${name} must be a string`)
  }
  return value
}

function optionalStr(value: unknown, name: string): string | undefined {
  return value === undefined ? undefined : str(value, name)
}

function num(value: unknown, name: string): number {
  if (typeof value !== "number" || Number.isNaN(value)) {
    throw new ExpressionError(`${name} must be a number`)
  }
  return value
}

function optionalNum(value: unknown, name: string): number | undefined {
  return value === undefined ? undefined : num(value, name)
}

function fn(value: unknown, name: string): (...args: unknown[]) => unknown {
  if (!isSafeFunction(value)) {
    throw new ExpressionError(`${name} must be a function`)
  }
  return value as (...args: unknown[]) => unknown
}

function assertLength(length: number, limits: EvaluationLimits): void {
  if (!(length <= limits.maxStringLength)) {
    throw new ExpressionError(
      `Expression produced a string longer than ${limits.maxStringLength} characters`
    )
  }
}

/** `Array.prototype.join` that stops as soon as the result gets too long. */
function joinGuarded(
  parts: unknown[],
  separator: string,
  limits: EvaluationLimits
): string {
  let result = ""
  for (let index = 0; index < parts.length; index++) {
    if (index > 0) {
      result += separator
    }
    result += stringify(parts[index])
    assertLength(result.length, limits)
  }
  return result
}

function numbers(self: unknown[]): number[] {
  return self.map((item) => {
    const value = typeof item === "string" ? Number(item) : item
    if (typeof value !== "number" || Number.isNaN(value)) {
      throw new ExpressionError("Expected an array of numbers")
    }
    return value
  })
}

function toJsonString(self: unknown): string {
  return JSON.stringify(self) ?? "null"
}

// -------------------------------------------------------------- strings

const stringMethods: MethodTable<string> = {
  toUpperCase: (self) => self.toUpperCase(),
  toLowerCase: (self) => self.toLowerCase(),
  trim: (self) => self.trim(),
  trimStart: (self) => self.trimStart(),
  trimEnd: (self) => self.trimEnd(),
  toString: (self: string) => self,
  includes: (self, [search, position]) =>
    self.includes(str(search, "search"), optionalNum(position, "position")),
  startsWith: (self, [search, position]) =>
    self.startsWith(str(search, "search"), optionalNum(position, "position")),
  endsWith: (self, [search, position]) =>
    self.endsWith(str(search, "search"), optionalNum(position, "position")),
  indexOf: (self, [search, position]) =>
    self.indexOf(str(search, "search"), optionalNum(position, "position")),
  lastIndexOf: (self, [search]) => self.lastIndexOf(str(search, "search")),
  slice: (self, [start, end]) =>
    self.slice(optionalNum(start, "start"), optionalNum(end, "end")),
  substring: (self, [start, end]) =>
    self.substring(num(start, "start"), optionalNum(end, "end")),
  charAt: (self, [index]) => self.charAt(optionalNum(index, "index") ?? 0),
  at: (self, [index]) => self.at(optionalNum(index, "index") ?? 0),
  concat: (self, args) => self + args.map(stringify).join(""),
  localeCompare: (self, [other]) => self.localeCompare(str(other, "other")),
  split: (self, [separator, limit]) =>
    self.split(str(separator, "separator"), optionalNum(limit, "limit")),
  // The replacement is inserted literally: `$&`-style patterns are not expanded.
  replace: (self, [search, replacement]) => {
    const replaceWith = str(replacement, "replacement")
    return self.replace(str(search, "search"), () => replaceWith)
  },
  replaceAll: (self, [search, replacement], limits) =>
    joinGuarded(
      self.split(str(search, "search")),
      str(replacement, "replacement"),
      limits
    ),
  repeat: (self, [count], limits) => {
    const times = num(count, "count")
    if (times < 0 || !Number.isFinite(times)) {
      throw new ExpressionError("count must be a positive number")
    }
    assertLength(self.length * times, limits)
    return self.repeat(times)
  },
  padStart: (self, [length, fill], limits) => {
    assertLength(num(length, "length"), limits)
    return self.padStart(num(length, "length"), optionalStr(fill, "fill"))
  },
  padEnd: (self, [length, fill], limits) => {
    assertLength(num(length, "length"), limits)
    return self.padEnd(num(length, "length"), optionalStr(fill, "fill"))
  },

  // extensions
  isEmpty: (self) => self.length === 0,
  isNotEmpty: (self) => self.length > 0,
  toNumber: (self) => {
    const value = Number(self)
    if (self.trim() === "" || Number.isNaN(value)) {
      throw new ExpressionError(`"${self.slice(0, 50)}" is not a number`)
    }
    return value
  },
  toBoolean: (self) =>
    !["", "false", "0", "no", "off"].includes(self.trim().toLowerCase()),
  toTitleCase: (self) =>
    self
      .split(" ")
      .map((word) => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase())
      .join(" "),
  isEmail: (self) => {
    const at = self.indexOf("@")
    const domain = self.slice(at + 1)
    return (
      at > 0 &&
      at === self.lastIndexOf("@") &&
      !self.includes(" ") &&
      domain.includes(".") &&
      !domain.startsWith(".") &&
      !domain.endsWith(".")
    )
  },
  extractDomain: (self) => {
    if (self.includes("@") && !self.includes("/")) {
      return self.slice(self.lastIndexOf("@") + 1)
    }
    try {
      return new URL(self).hostname
    } catch {
      return undefined
    }
  },
  parseJson: (self) => {
    try {
      return JSON.parse(self)
    } catch {
      throw new ExpressionError("parseJson: the string is not valid JSON")
    }
  },
  toJsonString,
  urlEncode: (self) => encodeURIComponent(self),
  urlDecode: (self) => {
    try {
      return decodeURIComponent(self)
    } catch {
      throw new ExpressionError("urlDecode: the string is not valid")
    }
  },
  base64Encode: (self) => Buffer.from(self, "utf8").toString("base64"),
  base64Decode: (self) => Buffer.from(self, "base64").toString("utf8"),
  toTimestamp: (self) => {
    const value = Date.parse(self)
    if (Number.isNaN(value)) {
      throw new ExpressionError(`"${self.slice(0, 50)}" is not a date`)
    }
    return value
  },
}

// --------------------------------------------------------------- arrays

const arrayMethods: MethodTable<unknown[]> = {
  map: (self, [callback]) => {
    const call = fn(callback, "callback")
    return self.map((item, index) => call(item, index))
  },
  filter: (self, [callback]) => {
    const call = fn(callback, "callback")
    return self.filter((item, index) => call(item, index))
  },
  find: (self, [callback]) => {
    const call = fn(callback, "callback")
    return self.find((item, index) => call(item, index))
  },
  findIndex: (self, [callback]) => {
    const call = fn(callback, "callback")
    return self.findIndex((item, index) => call(item, index))
  },
  some: (self, [callback]) => {
    const call = fn(callback, "callback")
    return self.some((item, index) => call(item, index))
  },
  every: (self, [callback]) => {
    const call = fn(callback, "callback")
    return self.every((item, index) => call(item, index))
  },
  flatMap: (self, [callback]) => {
    const call = fn(callback, "callback")
    return self.flatMap((item, index) => call(item, index))
  },
  reduce: (self, args) => {
    const call = fn(args[0], "callback")
    const reducer = (accumulator: unknown, item: unknown, index: number) =>
      call(accumulator, item, index)
    if (args.length > 1) {
      return self.reduce(reducer, args[1])
    }
    if (self.length === 0) {
      throw new ExpressionError("reduce of an empty array needs an initial value")
    }
    return self.reduce(reducer)
  },
  sort: (self, [comparator]) => {
    const copy = [...self]
    if (comparator === undefined) {
      if (!copy.every(isPrimitive)) {
        throw new ExpressionError(
          "sort needs a comparator for arrays of objects"
        )
      }
      return copy.every((item) => typeof item === "number")
        ? (copy as number[]).sort((a, b) => a - b)
        : copy.sort()
    }
    const call = fn(comparator, "comparator")
    return copy.sort((a, b) => Number(call(a, b)) || 0)
  },
  reverse: (self) => [...self].reverse(),
  includes: (self, [item]) => self.includes(item),
  indexOf: (self, [item]) => self.indexOf(item),
  slice: (self, [start, end]) =>
    self.slice(optionalNum(start, "start"), optionalNum(end, "end")),
  concat: (self, args) => self.concat(...args),
  flat: (self, [depth]) => self.flat(optionalNum(depth, "depth") ?? 1),
  at: (self, [index]) => self.at(optionalNum(index, "index") ?? 0),
  join: (self, [separator], limits) =>
    joinGuarded(self, optionalStr(separator, "separator") ?? ",", limits),

  // extensions
  first: (self) => self[0],
  last: (self) => self[self.length - 1],
  isEmpty: (self) => self.length === 0,
  isNotEmpty: (self) => self.length > 0,
  sum: (self) => numbers(self).reduce((total, value) => total + value, 0),
  average: (self) =>
    self.length === 0
      ? 0
      : numbers(self).reduce((total, value) => total + value, 0) / self.length,
  min: (self) => (self.length === 0 ? undefined : Math.min(...numbers(self))),
  max: (self) => (self.length === 0 ? undefined : Math.max(...numbers(self))),
  unique: (self) => [...new Set(self)],
  compact: (self) =>
    self.filter((item) => item !== null && item !== undefined && item !== ""),
  pluck: (self, [key]) => {
    const field = str(key, "key")
    assertKeyAllowed(field)
    return self.map((item) =>
      isPlainObject(item) && Object.hasOwn(item, field) ? item[field] : undefined
    )
  },
  toJsonString,
}

// -------------------------------------------------------------- numbers

const numberMethods: MethodTable<number> = {
  toString: (self: number) => String(self),
  toFixed: (self, [digits]) => {
    const count = optionalNum(digits, "digits") ?? 0
    if (count < 0 || count > 20) {
      throw new ExpressionError("digits must be between 0 and 20")
    }
    return self.toFixed(count)
  },
  round: (self, [decimals]) => {
    const factor = 10 ** Math.min(optionalNum(decimals, "decimals") ?? 0, 15)
    return Math.round(self * factor) / factor
  },
  floor: (self) => Math.floor(self),
  ceil: (self) => Math.ceil(self),
  abs: (self) => Math.abs(self),
  isEven: (self) => self % 2 === 0,
  isOdd: (self) => Math.abs(self % 2) === 1,
  toBoolean: (self) => self !== 0,
  toJsonString,
}

const booleanMethods: MethodTable<boolean> = {
  toString: (self: boolean) => String(self),
  toNumber: (self) => (self ? 1 : 0),
  toJsonString,
}

// -------------------------------------------------------------- objects

const objectMethods: MethodTable<Record<string, unknown>> = {
  keys: (self) => Object.keys(self),
  values: (self) => Object.values(self),
  entries: (self) => Object.entries(self),
  isEmpty: (self) => Object.keys(self).length === 0,
  isNotEmpty: (self) => Object.keys(self).length > 0,
  hasField: (self, [key]) => Object.hasOwn(self, str(key, "key")),
  removeField: (self, [key]) => {
    const field = str(key, "key")
    return Object.fromEntries(
      Object.entries(self).filter(([name]) => name !== field)
    )
  },
  merge: (self, [other]) => {
    if (!isPlainObject(other)) {
      throw new ExpressionError("merge expects an object")
    }
    return copyEntries([
      ...Object.entries(self),
      ...Object.entries(other),
    ])
  },
  toJsonString,
}

/** Builds an object from entries, refusing blocked keys. */
export function copyEntries(
  entries: Iterable<[string, unknown]>
): Record<string, unknown> {
  const result: Record<string, unknown> = {}
  for (const [key, value] of entries) {
    assertKeyAllowed(key)
    result[key] = value
  }
  return result
}

export function findMethod(
  target: unknown,
  name: string
): ((args: unknown[], limits: EvaluationLimits) => unknown) | undefined {
  let table: MethodTable<any> | undefined

  if (typeof target === "string") {
    table = stringMethods
  } else if (typeof target === "number") {
    table = numberMethods
  } else if (typeof target === "boolean") {
    table = booleanMethods
  } else if (Array.isArray(target)) {
    table = arrayMethods
  } else if (isPlainObject(target)) {
    table = objectMethods
  }

  if (!table || !Object.hasOwn(table, name)) {
    return undefined
  }

  const method = table[name]
  return (args, limits) => method(target, args, limits)
}
