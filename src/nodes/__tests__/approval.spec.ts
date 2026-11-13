import { approvalNode, timeoutMs, reminderMs, DEFAULT_APPROVAL_MS } from "../builtin/approval"

const suspend = (parameters: any) => approvalNode.suspend!({ parameters, input: {}, trigger: { type: "manual", data: {} }, automation: { id: "a", name: "Refunds" }, container: {} as any } as any) as any
const check = (parameters: any) => approvalNode.check!(parameters)
const MIN = 60_000, HOUR = 3_600_000, DAY = 86_400_000

describe("approval timeout", () => {
  it("counts in the chosen unit, hours by default, and keeps the old timeout_hours working", () => {
    expect(timeoutMs({ timeout: 90, timeout_unit: "minutes" })).toBe(90 * MIN)
    expect(timeoutMs({ timeout: 2, timeout_unit: "days" })).toBe(2 * DAY)
    expect(timeoutMs({ timeout: 3 })).toBe(3 * HOUR)
    expect(timeoutMs({ timeout_hours: 5 })).toBe(5 * HOUR)
    expect(timeoutMs({ timeout: 1, timeout_hours: 5 })).toBe(HOUR) // the new setting wins
    expect(timeoutMs({})).toBe(DEFAULT_APPROVAL_MS)
    expect(timeoutMs({ timeout: 0.5 })).toBe(30 * MIN)
  })
  it("refuses less than a minute, more than 90 days, a bad unit and text", () => {
    for (const p of [{ timeout: 0 }, { timeout: 30, timeout_unit: "seconds" }, { timeout: 91, timeout_unit: "days" }, { timeout: "soon" }, { timeout: 0.5, timeout_unit: "minutes" }]) {
      expect(typeof timeoutMs(p as any)).toBe("string")
    }
    expect(check({ timeout: 91, timeout_unit: "days" })[0]).toMatch(/between 1 minute and 90 days/)
    expect(check({ timeout: 2, timeout_unit: "days" })).toEqual([])
    expect(check({ timeout: "={{ $json.hours }}" })).toEqual([])
  })
  it("parks until the timeout and keeps the question", () => {
    const before = Date.now()
    const out = suspend({ title: "Refund", message: "Check", timeout: 2, timeout_unit: "days" })
    expect(out.resume_at.getTime() - before).toBeGreaterThanOrEqual(2 * DAY - 50)
    expect(out.pending).toEqual({ kind: "approval", title: "Refund", message: "Check" })
    expect(suspend({}).pending.title).toBe("Approval needed in Refunds")
    expect(() => suspend({ timeout: 100, timeout_unit: "days" })).toThrow(/1 minute and 90 days/)
  })
})

describe("approval reminder", () => {
  it("is due part-way, and carries who to email and the template", () => {
    const before = Date.now()
    const out = suspend({ timeout: 2, timeout_unit: "days", reminder_after: 12, reminder_unit: "hours", reminder_to: "a@x.com, b@x.com", reminder_template: "nudge" })
    expect(new Date(out.pending.remind_at).getTime() - before).toBeGreaterThanOrEqual(12 * HOUR - 50)
    expect(out.pending).toMatchObject({ remind_to: ["a@x.com", "b@x.com"], remind_template: "nudge" })
    expect(suspend({ reminder_after: 1, reminder_unit: "days" }).pending.remind_at).toBeDefined() // against the 7 day default
    expect(suspend({}).pending.remind_at).toBeUndefined()
    expect(reminderMs({})).toBeNull()
  })
  it("must come before the timeout, and recipients must be addresses", () => {
    expect(check({ timeout: 1, timeout_unit: "hours", reminder_after: 60, reminder_unit: "minutes" })[0]).toMatch(/shorter than the timeout/)
    expect(check({ timeout: 1, reminder_after: 2 })[0]).toMatch(/shorter than the timeout/)
    expect(check({ reminder_after: 8, reminder_unit: "days" })[0]).toMatch(/shorter than the timeout/)
    expect(check({ timeout: 2, reminder_after: 1 })).toEqual([])
    expect(check({ timeout: "={{ $json.h }}", reminder_after: 5 })).toEqual([])
    expect(check({ reminder_after: 0.5, reminder_unit: "minutes" })[0]).toMatch(/1 minute/)
    expect(check({ reminder_after: 1, reminder_to: "nope" })[0]).toMatch(/not an email address/)
    expect(() => suspend({ timeout: 1, reminder_after: 2 })).toThrow(/shorter than the timeout/)
  })
})
