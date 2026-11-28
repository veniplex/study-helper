import { z } from "zod"
import type { OpenBlock } from "@/lib/luf"
import type { CriterionStatus, GradeResult } from "./types"

/** Runtime guard for the grader output: it comes over the network, so it is untrusted. */
export const gradeResultSchema = z.object({
  block_id: z.string(),
  score: z.number().min(0),
  max_score: z.number().positive(),
  criteria: z.array(
    z.object({
      id: z.string(),
      status: z.enum(["met", "partly", "missing"]),
      points: z.number().min(0),
      evidence: z.string().nullable(),
    }),
  ),
  feedback: z.object({
    right: z.string().nullable(),
    missing: z.string().nullable(),
    wrong: z.string().nullable(),
  }),
  sources: z.array(z.object({ chunk_id: z.string(), material_id: z.string(), locator: z.string().optional() })),
  confidence: z.number().min(0).max(1),
})

export function parseGradeResult(raw: unknown): GradeResult | null {
  const r = gradeResultSchema.safeParse(raw)
  return r.success ? (r.data as GradeResult) : null
}

export function rubricTotal(block: OpenBlock): number {
  return block.rubric.reduce((s, c) => s + c.points, 0)
}

/** Points of a self-graded criterion: all, half, none. */
export function selfGradePoints(points: number, status: CriterionStatus): number {
  return status === "met" ? points : status === "partly" ? points / 2 : 0
}

export function selfGradeScore(block: OpenBlock, ratings: Record<string, CriterionStatus>): number {
  return block.rubric.reduce((s, c) => s + selfGradePoints(c.points, ratings[c.id] ?? "missing"), 0)
}

/** Scale a grader score onto the rubric total, in case the grader reports another maximum. */
export function normalizeScore(block: OpenBlock, result: GradeResult): { score: number; maxScore: number } {
  const total = rubricTotal(block)
  const ratio = result.max_score > 0 ? result.score / result.max_score : 0
  return { score: Math.min(total, Math.max(0, ratio * total)), maxScore: total }
}
