import { DEFAULT_RETENTION_DAYS, retentionDays } from "../retention"

describe("retentionDays", () => {
  it("defaults to 30 days", () => {
    expect(retentionDays(undefined)).toBe(DEFAULT_RETENTION_DAYS)
    expect(retentionDays("")).toBe(30)
    expect(retentionDays("  ")).toBe(30)
  })
  it("reads a number of days", () => {
    expect(retentionDays("7")).toBe(7)
    expect(retentionDays(" 90 ")).toBe(90)
  })
  it("keeps runs forever for 0 or off", () => {
    expect(retentionDays("0")).toBeNull()
    expect(retentionDays("off")).toBeNull()
    expect(retentionDays("OFF")).toBeNull()
  })
  it("falls back to the default for anything else", () => {
    expect(retentionDays("-3")).toBe(30)
    expect(retentionDays("1.5")).toBe(30)
    expect(retentionDays("soon")).toBe(30)
  })
})
