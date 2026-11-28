import type { CriterionStatus } from "@/lib/model"
import type { GradingChunk, GradingProfile, RubricCriterionInput } from "../types"

/**
 * Golden set for grading consistency (spec 9.1: "a fixed set of answers with
 * human scores; report agreement within one point and repeat-run stability").
 * Every case is one question with a rubric and a few answers whose
 * per-criterion outcome was decided by hand. The cases span three unrelated
 * fields (economics, law, computer science) so no prompt can lean on a subject.
 */

export type GoldenExpectation = { status: CriterionStatus; points: number }

export type GoldenAnswer = {
  id: string
  /** What the answer demonstrates (for reports). */
  label: string
  answer: string
  /** Human outcome per rubric criterion id. */
  expected: Record<string, GoldenExpectation>
  /**
   * Literal quotes of the answer a good grader would cite per criterion (for
   * `met` and `partly`). The scripted model uses them; they are checked against
   * the answer in the tests.
   */
  quotes: Record<string, string>
}

export type GoldenCase = {
  field: string
  id: string
  blockType: "short_answer" | "long_answer" | "code_answer"
  prompt: string
  rubric: RubricCriterionInput[]
  chunks: GradingChunk[]
  profile: GradingProfile
  code?: { language: string }
  answers: GoldenAnswer[]
}

export const expectedScore = (a: GoldenAnswer): number => Object.values(a.expected).reduce((s, e) => s + e.points, 0)
export const maxScoreOf = (c: GoldenCase): number => c.rubric.reduce((s, r) => s + r.points, 0)
