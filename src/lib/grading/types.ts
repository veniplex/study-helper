import type { ChunkLocator, CriterionStatus, GradingCriterion, GradingResult, TerminologyStrictness } from "@/lib/model"

/**
 * Shared shapes of the check-and-coach package (F13 grading, F14 free recall,
 * F15 explain-it, F18 diagnosis). Pure types: no server imports.
 */

/** A rubric criterion as the LUF block carries it (6.3). */
export type RubricCriterionInput = {
  id: string
  text: string
  points: number
  sources?: { chunk_id: string; material_id: string; locator?: string }[]
}

/** A cited chunk handed to the model as quoted data. */
export type GradingChunk = {
  id: string
  text: string
  materialId?: string
  locator?: ChunkLocator | null
  heading?: string
}

/** The part of the course profile the checks need (section 3). */
export type GradingProfile = {
  terminologyStrictness: TerminologyStrictness
  answerConventions?: string
  /** Output language (ISO code); undefined = language of the material. */
  language?: string
}

export const DEFAULT_PROFILE: GradingProfile = { terminologyStrictness: "medium" }

/** What the model returns per criterion, before the server verifies it. */
export type RawCriterion = {
  id: string
  status: CriterionStatus
  points: number
  evidence: string | null
  contradictsSources?: boolean
}

export type PostProcessed = {
  criteria: GradingCriterion[]
  score: number
  maxScore: number
  /** Criteria whose quoted evidence was not found in the answer (downgraded). */
  fabricated: string[]
  /** Criteria that would have earned points but contradict the sources (downgraded). */
  contradicted: string[]
}

/** Why the learner is asked to grade themselves (7.3, 8.3). */
export const SELF_GRADE_REASONS = [
  "low_confidence",
  "unavailable",
  "budget_exceeded",
  "small_model",
  "invalid_output",
  "unreliable_evidence",
] as const
export type SelfGradeReason = (typeof SELF_GRADE_REASONS)[number]

/** The rubric as shown for self-grading. */
export type RubricView = { id: string; text: string; points: number }

export type { CriterionStatus, GradingCriterion, GradingResult }
