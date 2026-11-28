import { describe, expect, it } from "vitest"
import * as luf from "./index"

describe("public API", () => {
  it("exports the documented entry points", () => {
    for (const name of [
      "LUF_VERSION", "unitSchema", "lufJsonSchema", "parseExpression", "evaluateExpression", "resolveVariables", "formatValue",
      "scoreBlock", "createSession", "sessionReducer", "primaryButton", "ratingForOutcome", "ratingsForUnit", "PATTERNS",
      "choosePattern", "validateUnit", "validateUnitFull", "GOLDEN_UNITS",
    ]) {
      expect(luf, name).toHaveProperty(name)
    }
    expect(luf.LUF_VERSION).toBe("1.0")
  })

  it("validates and plays a golden unit through the public API only", () => {
    const unit = luf.GOLDEN_UNITS[0]!.unit
    const r = luf.validateUnit(JSON.parse(JSON.stringify(unit)))
    expect(r.ok).toBe(true)
    let s = luf.createSession(r.unit!)
    s = luf.sessionReducer(s, { type: "start", now: 0 })
    expect(luf.primaryButton(s).label).toBe("Next")
  })
})
