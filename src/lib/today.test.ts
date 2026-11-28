import { describe, expect, it } from "vitest"
import {
  addDaysToKey,
  dayKeyInZone,
  daysBetweenKeys,
  isValidTimeZone,
  mondayOfKey,
  resolveTimeZone,
  weekdayOfKey,
} from "./today"

// 2026-11-28 23:30 UTC is already 29 Nov in Berlin and Auckland, still 28 Nov in Los Angeles.
const lateUtc = new Date("2026-11-28T23:30:00Z")

describe("dayKeyInZone", () => {
  it("follows the given zone around midnight", () => {
    expect(dayKeyInZone(lateUtc, "UTC")).toBe("2026-11-28")
    expect(dayKeyInZone(lateUtc, "Europe/Berlin")).toBe("2026-11-29")
    expect(dayKeyInZone(lateUtc, "Pacific/Auckland")).toBe("2026-11-29")
    expect(dayKeyInZone(lateUtc, "America/Los_Angeles")).toBe("2026-11-28")
  })

  it("shows the previous day for a zone behind UTC just after UTC midnight", () => {
    expect(dayKeyInZone(new Date("2026-11-29T01:00:00Z"), "America/New_York")).toBe("2026-11-28")
  })

  it("falls back to the server zone for null or invalid zones", () => {
    const server = dayKeyInZone(lateUtc, resolveTimeZone(null))
    expect(dayKeyInZone(lateUtc, null)).toBe(server)
    expect(dayKeyInZone(lateUtc, "Not/AZone")).toBe(server)
    expect(dayKeyInZone(lateUtc)).toBe(server)
  })
})

describe("time zone validation", () => {
  it("accepts IANA names and rejects junk", () => {
    expect(isValidTimeZone("Europe/Berlin")).toBe(true)
    expect(isValidTimeZone("Nope/Nowhere")).toBe(false)
    expect(isValidTimeZone("")).toBe(false)
    expect(isValidTimeZone(null)).toBe(false)
  })

  it("resolves invalid input to a valid server zone", () => {
    expect(isValidTimeZone(resolveTimeZone("garbage"))).toBe(true)
  })
})

describe("day key arithmetic", () => {
  it("adds days across month and year ends", () => {
    expect(addDaysToKey("2026-12-31", 1)).toBe("2027-01-01")
    expect(addDaysToKey("2026-03-01", -1)).toBe("2026-02-28")
  })

  it("counts days between keys, also across a DST change", () => {
    expect(daysBetweenKeys("2026-11-28", "2026-12-09")).toBe(11)
    expect(daysBetweenKeys("2026-03-28", "2026-03-30")).toBe(2)
    expect(daysBetweenKeys("2026-12-09", "2026-11-28")).toBe(-11)
  })

  it("finds weekday and Monday, Monday first", () => {
    // 2026-11-28 is a Saturday
    expect(weekdayOfKey("2026-11-28")).toBe(5)
    expect(mondayOfKey("2026-11-28")).toBe("2026-11-23")
    expect(mondayOfKey("2026-11-23")).toBe("2026-11-23")
    expect(weekdayOfKey("2026-11-29")).toBe(6)
  })
})
