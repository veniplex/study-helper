import { describe, expect, it } from "vitest"
import { nextExamPerCourse, type ExamCandidate } from "./exam-pick"

const cand = (over: Partial<ExamCandidate>): ExamCandidate => ({
  courseId: "a",
  date: "2026-12-09",
  title: null,
  source: "goal",
  goalId: null,
  oral: false,
  ...over,
})

describe("nextExamPerCourse", () => {
  it("keeps the earliest exam per course", () => {
    const out = nextExamPerCourse([
      cand({ courseId: "a", date: "2027-01-20" }),
      cand({ courseId: "a", date: "2026-12-09" }),
      cand({ courseId: "b", date: "2026-12-01" }),
    ])
    expect(out.map((e) => [e.courseId, e.date])).toEqual([
      ["b", "2026-12-01"],
      ["a", "2026-12-09"],
    ])
  })

  it("prefers the goal over an event on the same day", () => {
    const out = nextExamPerCourse([
      cand({ source: "event", title: "Exam (calendar)" }),
      cand({ source: "goal", goalId: "g1" }),
    ])
    expect(out).toHaveLength(1)
    expect(out[0]?.goalId).toBe("g1")
  })

  it("lets an earlier event beat a later goal", () => {
    const out = nextExamPerCourse([
      cand({ source: "goal", date: "2026-12-20", goalId: "g1" }),
      cand({ source: "event", date: "2026-12-10" }),
    ])
    expect(out[0]?.source).toBe("event")
  })

  it("returns nothing for no candidates", () => {
    expect(nextExamPerCourse([])).toEqual([])
  })
})
