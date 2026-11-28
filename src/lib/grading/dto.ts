import type { GradingResult } from "@/lib/model"

/**
 * The 7.3 result JSON as the renderer expects it (`gradeResultSchema` in
 * `src/components/luf/grading.ts`: snake_case, `locator` as the ready-to-render
 * label). The database keeps the camelCase `GradingResult`; this is the wire
 * form of every endpoint that returns a grading.
 */
export type GradeResultDto = {
  block_id: string
  score: number
  max_score: number
  criteria: { id: string; status: "met" | "partly" | "missing"; points: number; evidence: string | null }[]
  feedback: { right: string | null; missing: string | null; wrong: string | null }
  sources: { chunk_id: string; material_id: string; locator?: string }[]
  confidence: number
}

export function toGradeResultDto(result: GradingResult, blockId?: string | null): GradeResultDto {
  return {
    block_id: result.blockId ?? blockId ?? "",
    score: result.score,
    max_score: result.maxScore,
    criteria: result.criteria.map((c) => ({ id: c.id, status: c.status, points: c.points, evidence: c.evidence })),
    // Key order is part of the contract: right, missing, wrong.
    feedback: { right: result.feedback.right, missing: result.feedback.missing, wrong: result.feedback.wrong },
    sources: result.sources.map((s) => ({
      chunk_id: s.chunkId,
      material_id: s.materialId,
      ...(s.locator?.label ? { locator: s.locator.label } : {}),
    })),
    confidence: result.confidence,
  }
}
