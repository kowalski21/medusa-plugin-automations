import { formatRemaining } from "./countdown"

describe("formatRemaining", () => {
  it("counts down in the largest sensible units", () => {
    expect(formatRemaining(12_000)).toBe("12s")
    expect(formatRemaining(11_100)).toBe("12s")
    expect(formatRemaining(245_000)).toBe("4m 05s")
    expect(formatRemaining(3_723_000)).toBe("1h 02m 03s")
    expect(formatRemaining(90_000_000)).toBe("1d 1h 00m")
    expect(formatRemaining(-5)).toBe("0s")
  })
})
