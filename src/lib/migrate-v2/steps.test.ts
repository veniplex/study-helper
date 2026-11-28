import { describe, expect, it, vi } from "vitest"

vi.mock("server-only", () => ({}))

describe("legacyAnswerScore (1.x answer_log → attempt score)", () => {
  it("maps correctness to 1/0 and 1.x's ungraded free text to null", async () => {
    const { legacyAnswerScore } = await import("./steps")
    expect(legacyAnswerScore({ kind: "multiple_choice", correct: true, feedback: null })).toBe(1)
    expect(legacyAnswerScore({ kind: "multiple_choice", correct: false, feedback: null })).toBe(0)
    expect(legacyAnswerScore({ kind: "free_text", correct: true, feedback: "Richtig." })).toBe(1)
    expect(legacyAnswerScore({ kind: "free_text", correct: false, feedback: "Kernpunkt fehlt." })).toBe(0)
    // submitAttempt stored correct=false without feedback when no AI could grade
    expect(legacyAnswerScore({ kind: "free_text", correct: false, feedback: null })).toBeNull()
    expect(legacyAnswerScore({ kind: "free_text", correct: null, feedback: null })).toBeNull()
  })
})
