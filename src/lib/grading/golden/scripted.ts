import type { GradeModelOutput } from "@/lib/llm/functions/grade-open-answer"
import type { GoldenAnswer, GoldenCase } from "./types"

/**
 * What a perfect grader would answer for a golden answer: the human statuses
 * and points with quotes taken from the answer. Tests feed it (optionally
 * bent) to the real post-processing through a scripted provider; it is not a
 * model and says nothing about model quality.
 */
export function perfectModelOutput(c: GoldenCase, a: GoldenAnswer, overrides: Partial<GradeModelOutput> = {}): GradeModelOutput {
  const criteria = c.rubric.map((r) => {
    const e = a.expected[r.id]!
    return {
      id: r.id,
      status: e.status,
      points: e.points,
      evidence: e.status === "missing" ? null : (a.quotes[r.id] ?? null),
      contradictsSources: false,
    }
  })
  const open = criteria.filter((x) => x.status !== "met").map((x) => x.id)
  return {
    criteria,
    feedback: {
      right: criteria.some((x) => x.status !== "missing") ? "You covered part of the criteria." : null,
      missing: open.length ? `Open: ${open.join(", ")}.` : null,
      wrong: null,
    },
    sourceChunkIds: c.chunks.slice(0, 1).map((k) => k.id),
    confidence: 0.9,
    ...overrides,
  }
}
