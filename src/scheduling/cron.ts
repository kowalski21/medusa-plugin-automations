import { CronExpressionParser } from "cron-parser"

/**
 * Cron schedules: five fields (minute hour day-of-month month day-of-week) in
 * an IANA time zone, default UTC. Seconds are not accepted: schedules are
 * checked once a minute.
 */
export const DEFAULT_TIMEZONE = "UTC"

export function isValidTimezone(timezone: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: timezone })
    return true
  } catch {
    return false
  }
}

/** A message when the schedule cannot be used, otherwise null. */
export function cronProblem(expression: unknown, timezone?: string | null): string | null {
  if (typeof expression !== "string" || !expression.trim()) {
    return "trigger_cron is required when trigger_type is cron"
  }
  const fields = expression.trim().split(/\s+/)
  if (fields.length !== 5) {
    return `trigger_cron needs five fields (minute hour day-of-month month day-of-week), found ${fields.length}`
  }
  if (timezone && !isValidTimezone(timezone)) {
    return `trigger_timezone "${timezone}" is not a time zone name such as Europe/Berlin`
  }
  try {
    CronExpressionParser.parse(expression.trim(), { tz: timezone || DEFAULT_TIMEZONE }).next()
  } catch (error) {
    return `trigger_cron is not a valid schedule: ${(error as Error).message}`
  }
  return null
}

/** The next time the schedule fires after `from`; null when it never does again. */
export function nextCronRun(
  expression: string,
  timezone: string | null | undefined,
  from: Date = new Date()
): Date | null {
  try {
    const parsed = CronExpressionParser.parse(expression.trim(), {
      currentDate: from,
      tz: timezone || DEFAULT_TIMEZONE,
    })
    return parsed.hasNext() ? parsed.next().toDate() : null
  } catch {
    return null
  }
}

/** The next `count` times the schedule fires after `from`. */
export function upcomingCronRuns(
  expression: string,
  timezone: string | null | undefined,
  count: number,
  from: Date = new Date()
): Date[] {
  const runs: Date[] = []
  let cursor = from
  for (let i = 0; i < count; i++) {
    const next = nextCronRun(expression, timezone, cursor)
    if (!next) break
    runs.push(next)
    cursor = next
  }
  return runs
}

/**
 * The `next_run_at` an automation should have: the schedule's next time when it
 * is active and on a cron trigger, otherwise null.
 */
export function scheduleFor(
  automation: {
    is_active: boolean
    trigger_type: string
    trigger_cron?: string | null
    trigger_timezone?: string | null
  },
  from: Date = new Date()
): Date | null {
  if (!automation.is_active || automation.trigger_type !== "cron" || !automation.trigger_cron) {
    return null
  }
  return nextCronRun(automation.trigger_cron, automation.trigger_timezone, from)
}
