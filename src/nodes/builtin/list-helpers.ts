import { MedusaError } from "@medusajs/framework/utils"

export const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

/** Reads `a.b.c` (and `a.0.b`) from a value; undefined when any step is missing. */
export function getPath(value: unknown, path: string): unknown {
  if (!path) return value
  let current: unknown = value
  for (const key of path.split(".")) {
    if (current === null || current === undefined) return undefined
    if (Array.isArray(current)) {
      current = current[Number(key)]
    } else if (isObject(current)) {
      current = Object.hasOwn(current, key) ? current[key] : undefined
    } else {
      return undefined
    }
  }
  return current
}

/** The list a node works on: the `items` setting when given, else the data that reached it. */
export function listFrom(node: string, items: unknown, input: unknown): unknown[] {
  const value = items === undefined || items === null || items === "" ? input : items
  if (Array.isArray(value)) return value
  throw new MedusaError(
    MedusaError.Types.INVALID_DATA,
    `${node}: needs a list but got ${value === null ? "nothing" : typeof value === "object" ? "an object" : `a ${typeof value}`}. Set Items to the list, such as ={{ $json.items }}`
  )
}

const rank = (value: unknown) =>
  value === null || value === undefined ? 4 : typeof value === "number" ? 0 : typeof value === "string" ? 1 : typeof value === "boolean" ? 2 : 3

/** Orders two values: numbers by size, text by letters (digits by value), the rest by type. Nothing sorts last. */
export function compareValues(a: unknown, b: unknown): number {
  const ra = rank(a)
  const rb = rank(b)
  if (ra !== rb) return ra - rb
  if (ra === 0) return (a as number) - (b as number)
  if (ra === 1) return (a as string).localeCompare(b as string, undefined, { numeric: true, sensitivity: "base" })
  if (ra === 2) return Number(a) - Number(b)
  if (ra === 3) return JSON.stringify(a).localeCompare(JSON.stringify(b))
  return 0
}

/** A number from a number or a numeric text; undefined for anything else. */
export function toNumber(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return value
  if (typeof value === "string" && value.trim() !== "" && Number.isFinite(Number(value))) return Number(value)
  return undefined
}

export const MAX_ITEMS = 100_000
