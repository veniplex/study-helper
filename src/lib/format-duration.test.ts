import { describe, expect, it } from "vitest"
import { formatDuration } from "./format-duration"

describe("formatDuration", () => {
  it("formats minutes, hours and both", () => {
    expect(formatDuration(0)).toBe("0 min")
    expect(formatDuration(45)).toBe("45 min")
    expect(formatDuration(120)).toBe("2 h")
    expect(formatDuration(135)).toBe("2 h 15 min")
  })

  it("rounds and clamps", () => {
    expect(formatDuration(44.6)).toBe("45 min")
    expect(formatDuration(-5)).toBe("0 min")
  })
})
