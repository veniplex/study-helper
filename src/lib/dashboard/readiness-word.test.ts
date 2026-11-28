import { describe, expect, it } from "vitest"
import { readinessState } from "./readiness-word"

describe("readinessState", () => {
  it("is new without data", () => {
    expect(readinessState(null)).toBe("new")
  })

  it("maps the ranges onto solid, shaky and weak", () => {
    expect(readinessState(100)).toBe("solid")
    expect(readinessState(70)).toBe("solid")
    expect(readinessState(69)).toBe("shaky")
    expect(readinessState(40)).toBe("shaky")
    expect(readinessState(39)).toBe("weak")
    expect(readinessState(0)).toBe("weak")
  })
})
