import { describe, expect, it } from "vitest"
import { bucketReturns, formatIntervalLabel, secondsPerCard } from "./intervals"

describe("formatIntervalLabel", () => {
  const from = new Date("2026-03-10T10:00:00")
  const plus = (minutes: number) => new Date(from.getTime() + minutes * 60000)

  it("picks the coarsest natural unit", () => {
    expect(formatIntervalLabel(from, plus(10), "en")).toMatch(/10\s?min/)
    expect(formatIntervalLabel(from, plus(180), "en")).toMatch(/3\s?hr/)
    expect(formatIntervalLabel(from, plus(60 * 24 * 4), "en")).toMatch(/4\s?days?/)
    expect(formatIntervalLabel(from, plus(60 * 24 * 65), "en")).toMatch(/2\s?mths?|2\s?mo/)
  })

  it("never shows zero", () => {
    expect(formatIntervalLabel(from, from, "en")).toMatch(/^< /)
  })
})

describe("bucketReturns", () => {
  const now = new Date("2026-03-10T15:00:00")
  it("splits by local calendar day", () => {
    const dues = [
      new Date("2026-03-10T15:10:00"),
      new Date("2026-03-10T23:59:00"),
      new Date("2026-03-11T00:01:00"),
      new Date("2026-03-11T22:00:00"),
      new Date("2026-03-12T00:00:00"),
      new Date("2026-04-01T08:00:00"),
    ]
    expect(bucketReturns(dues, now)).toEqual({ today: 2, tomorrow: 2, later: 2 })
  })
})

describe("secondsPerCard", () => {
  it("uses the fallback until there are three data points", () => {
    expect(secondsPerCard([5, 5])).toBe(15)
    expect(secondsPerCard([10, 20, 30])).toBe(20)
  })
  it("averages only the last ten", () => {
    expect(secondsPerCard([100, ...Array(10).fill(10)])).toBe(10)
  })
})
