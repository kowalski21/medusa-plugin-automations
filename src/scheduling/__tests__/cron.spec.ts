import { cronProblem, nextCronRun, scheduleFor, upcomingCronRuns } from "../cron"

const from = new Date("2026-03-01T10:00:30Z")

describe("cronProblem", () => {
  it("accepts five fields", () => {
    expect(cronProblem("*/5 * * * *")).toBeNull()
    expect(cronProblem("0 9 * * 1-5", "Europe/Berlin")).toBeNull()
  })
  it("rejects missing, six-field and nonsense schedules", () => {
    expect(cronProblem("")).toMatch(/required/)
    expect(cronProblem(undefined)).toMatch(/required/)
    expect(cronProblem("* * * * * *")).toMatch(/five fields/)
    expect(cronProblem("61 * * * *")).toMatch(/not a valid schedule/)
  })
  it("rejects an unknown time zone", () => {
    expect(cronProblem("* * * * *", "Mars/Base")).toMatch(/time zone/)
  })
})

describe("nextCronRun", () => {
  it("finds the next minute boundary", () => {
    expect(nextCronRun("* * * * *", null, from)?.toISOString()).toBe("2026-03-01T10:01:00.000Z")
  })
  it("reads the schedule in its time zone", () => {
    // 09:00 in Berlin is 08:00 UTC in March before the clocks change
    expect(nextCronRun("0 9 * * *", "Europe/Berlin", from)?.toISOString()).toBe("2026-03-02T08:00:00.000Z")
  })
  it("returns null for an invalid schedule", () => {
    expect(nextCronRun("nope", null, from)).toBeNull()
  })
})

describe("upcomingCronRuns", () => {
  it("lists successive times", () => {
    expect(upcomingCronRuns("0 * * * *", null, 3, from).map((d) => d.toISOString())).toEqual([
      "2026-03-01T11:00:00.000Z",
      "2026-03-01T12:00:00.000Z",
      "2026-03-01T13:00:00.000Z",
    ])
  })
})

describe("scheduleFor", () => {
  const base = { is_active: true, trigger_type: "cron", trigger_cron: "0 * * * *" }
  it("schedules only active cron automations", () => {
    expect(scheduleFor(base, from)).not.toBeNull()
    expect(scheduleFor({ ...base, is_active: false }, from)).toBeNull()
    expect(scheduleFor({ ...base, trigger_type: "manual" }, from)).toBeNull()
  })
})
