import { MedusaError } from "@medusajs/framework/utils"
import type { NodeDefinition } from "../registry"
import { isObject, toNumber } from "./list-helpers"

type DateTimeParameters = {
  operation?: string
  value?: unknown
  other?: unknown
  amount?: number
  unit?: string
  format?: string
  timezone?: string
  as?: string
}

const OPERATIONS = ["add", "subtract", "diff", "start_of", "end_of", "format"]
const FORMATS = ["iso", "date", "time", "datetime", "unix", "unix_ms"]
const MS: Record<string, number> = { milliseconds: 1, seconds: 1000, minutes: 60_000, hours: 3_600_000, days: 86_400_000, weeks: 604_800_000 }
const CALENDAR = ["months", "years"]
const BOUNDARIES = ["minute", "hour", "day", "week", "month", "year"]

const fail = (message: string): never => {
  throw new MedusaError(MedusaError.Types.INVALID_DATA, `date_time: ${message}`)
}

/** A Date from ISO text or milliseconds since 1970 (UTC). Text without a zone is read as UTC. */
export function toDate(value: unknown, what = "value"): Date {
  let date: Date
  if (value instanceof Date) date = new Date(value.getTime())
  else if (typeof value === "number") date = new Date(value)
  else if (typeof value === "string" && value.trim()) {
    const text = value.trim()
    date = new Date(/^\d{4}-\d{2}-\d{2}$/.test(text) || /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/.test(text) ? `${text.replace(" ", "T")}${text.length === 10 ? "T00:00:00" : ""}Z` : text)
  } else return fail(`${what} must be a date such as 2026-03-01 or 2026-03-01T10:00:00Z`)
  if (Number.isNaN(date.getTime())) return fail(`${what} is not a valid date`)
  return date
}

/** Adds whole calendar months, keeping the day of the month where it exists (31 Jan + 1 month = 28/29 Feb). */
function addMonths(date: Date, months: number): Date {
  const result = new Date(date.getTime())
  const day = result.getUTCDate()
  result.setUTCDate(1)
  result.setUTCMonth(result.getUTCMonth() + months)
  const last = new Date(Date.UTC(result.getUTCFullYear(), result.getUTCMonth() + 1, 0)).getUTCDate()
  result.setUTCDate(Math.min(day, last))
  return result
}

function shift(date: Date, amount: number, unit: string): Date {
  const result = unit === "months" ? addMonths(date, amount) : unit === "years" ? addMonths(date, amount * 12) : new Date(date.getTime() + amount * MS[unit])
  if (Number.isNaN(result.getTime())) return fail("the result is outside the range of dates")
  return result
}

/** Whole calendar months from `b` to `a` (truncated toward zero). */
function monthsBetween(a: Date, b: Date): number {
  const sign = a >= b ? 1 : -1
  const [late, early] = sign === 1 ? [a, b] : [b, a]
  let months = (late.getUTCFullYear() - early.getUTCFullYear()) * 12 + late.getUTCMonth() - early.getUTCMonth()
  if (addMonths(early, months) > late) months--
  return sign * months
}

function startOf(date: Date, boundary: string): Date {
  const y = date.getUTCFullYear(), m = date.getUTCMonth(), d = date.getUTCDate()
  switch (boundary) {
    case "minute": return new Date(Date.UTC(y, m, d, date.getUTCHours(), date.getUTCMinutes()))
    case "hour": return new Date(Date.UTC(y, m, d, date.getUTCHours()))
    case "day": return new Date(Date.UTC(y, m, d))
    case "week": return new Date(Date.UTC(y, m, d - ((date.getUTCDay() + 6) % 7))) // weeks start on Monday
    case "month": return new Date(Date.UTC(y, m, 1))
    default: return new Date(Date.UTC(y, 0, 1))
  }
}

function formatDate(date: Date, format: string, timezone?: string): string | number {
  if (format === "iso") return date.toISOString()
  if (format === "unix") return Math.floor(date.getTime() / 1000)
  if (format === "unix_ms") return date.getTime()
  if (!timezone) {
    const iso = date.toISOString()
    return format === "date" ? iso.slice(0, 10) : format === "time" ? iso.slice(11, 19) : `${iso.slice(0, 10)} ${iso.slice(11, 19)}`
  }
  let text: string
  try {
    // the Swedish locale writes "2026-03-01 10:00:00", which is easy to cut
    text = new Intl.DateTimeFormat("sv-SE", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" }).format(date)
  } catch {
    return fail(`"${timezone}" is not a time zone name such as Europe/Paris`)
  }
  return format === "date" ? text.slice(0, 10) : format === "time" ? text.slice(11) : text
}

export const dateTimeNode: NodeDefinition<DateTimeParameters> = {
  type: "date_time",
  label: "Date & time",
  description:
    "Adds or subtracts time, measures the time between two dates, finds the start or end of a day, week, month or year, or formats a date. Dates are read as UTC unless they carry a zone.",
  parameters: {
    type: "object",
    required: ["operation"],
    properties: {
      operation: { enum: OPERATIONS, description: "add, subtract, diff (value minus other), start_of, end_of or format." },
      value: { description: "The date, such as ={{ $json.created_at }}. Empty uses the current time. Text (ISO 8601) or milliseconds since 1970." },
      other: { description: "diff only: the date to measure from." },
      amount: { type: "number", description: "add / subtract: how many units (a whole number for months and years)." },
      unit: {
        type: "string",
        description: "add / subtract / diff: milliseconds, seconds, minutes, hours, days, weeks, months or years. start_of / end_of: minute, hour, day, week (Monday), month or year.",
      },
      format: { enum: FORMATS, description: "format only: iso (default), date, time, datetime, unix (seconds) or unix_ms." },
      timezone: { type: "string", description: "format only, with date, time or datetime: a zone such as Europe/Paris (default UTC)." },
      as: { type: "string", description: "Put the result in this field of the input object (kept alongside the rest) instead of returning it alone." },
    },
  },
  check: ({ operation, unit, amount, format }) => {
    const problems: string[] = []
    const typed = (value: unknown): value is string => typeof value === "string" && !value.startsWith("=")
    if (typed(operation) && !OPERATIONS.includes(operation)) problems.push(`parameters.operation: use one of ${OPERATIONS.join(", ")}`)
    if (typed(format) && !FORMATS.includes(format)) problems.push(`parameters.format: use one of ${FORMATS.join(", ")}`)
    if (typed(operation) && ["add", "subtract", "diff"].includes(operation)) {
      if (!unit) problems.push("parameters.unit: choose the unit")
      else if (typed(unit) && ![...Object.keys(MS), ...CALENDAR].includes(unit)) problems.push(`parameters.unit: use one of ${[...Object.keys(MS), ...CALENDAR].join(", ")}`)
      if (operation !== "diff" && amount === undefined) problems.push("parameters.amount: say how many")
    }
    if (typed(operation) && ["start_of", "end_of"].includes(operation) && typed(unit) && !BOUNDARIES.includes(unit)) {
      problems.push(`parameters.unit: use one of ${BOUNDARIES.join(", ")}`)
    }
    return problems
  },
  execute: ({ parameters, input }) => {
    const { operation, unit = "", as } = parameters
    const date = parameters.value === undefined || parameters.value === null || parameters.value === "" ? new Date() : toDate(parameters.value)
    let result: string | number

    switch (operation) {
      case "add":
      case "subtract": {
        const amount = toNumber(parameters.amount)
        if (amount === undefined) return fail("amount must be a number")
        if (CALENDAR.includes(unit) && !Number.isInteger(amount)) return fail(`amount must be a whole number for ${unit}`)
        if (!(unit in MS) && !CALENDAR.includes(unit)) return fail(`unit must be one of ${[...Object.keys(MS), ...CALENDAR].join(", ")}`)
        result = shift(date, operation === "add" ? amount : -amount, unit).toISOString()
        break
      }
      case "diff": {
        const other = toDate(parameters.other, "other")
        if (unit === "months") result = monthsBetween(date, other)
        else if (unit === "years") result = Math.trunc(monthsBetween(date, other) / 12)
        else if (unit in MS) result = (date.getTime() - other.getTime()) / MS[unit]
        else return fail(`unit must be one of ${[...Object.keys(MS), ...CALENDAR].join(", ")}`)
        break
      }
      case "start_of":
      case "end_of": {
        if (!BOUNDARIES.includes(unit)) return fail(`unit must be one of ${BOUNDARIES.join(", ")}`)
        const start = startOf(date, unit)
        const step = { minute: ["minutes", 1], hour: ["hours", 1], day: ["days", 1], week: ["weeks", 1], month: ["months", 1], year: ["years", 1] }[unit] as [string, number]
        result = operation === "start_of" ? start.toISOString() : new Date(shift(start, step[1], step[0]).getTime() - 1).toISOString()
        break
      }
      case "format":
        result = formatDate(date, parameters.format ?? "iso", parameters.timezone)
        break
      default:
        return fail(`operation must be one of ${OPERATIONS.join(", ")}`)
    }

    return { output: as && isObject(input) ? { ...input, [as]: result } : result }
  },
}
