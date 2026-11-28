import type { ReactNode } from "react"
import type { LufEvent, LufSource, LufUnit, OpenBlock } from "@/lib/luf"

/** Status of one rubric criterion (spec 7.3). */
export type CriterionStatus = "met" | "partly" | "missing"

/** One criterion of a grading result (spec 7.3). */
export interface GradeCriterion {
  id: string
  status: CriterionStatus
  points: number
  /** A literal quote of the learner's answer for `met` and `partly`; null when nothing matches. */
  evidence: string | null
}

/** The result of grading one open block (F13, spec 7.3). */
export interface GradeResult {
  block_id: string
  score: number
  max_score: number
  criteria: GradeCriterion[]
  feedback: { right: string | null; missing: string | null; wrong: string | null }
  sources: LufSource[]
  /** 0 to 1. Below `CONFIDENCE_THRESHOLD` the learner self-grades instead. */
  confidence: number
}

/** Below this the AI score is not presented as final (spec 7.3). */
export const CONFIDENCE_THRESHOLD = 0.6

export interface GradeContext {
  unitId: string
  locale: string
  /** Aborted when the unit is left or the player unmounts. */
  signal: AbortSignal
}

/** Provided by the caller: sends the answer to F13 and resolves with the 7.3 result (or rejects). */
export type GradeOpenBlock = (block: OpenBlock, answer: string, ctx: GradeContext) => Promise<GradeResult>

/** The record the caller may persist next to the attempt of an open block. */
export interface GradingRecord {
  blockId: string
  /** `ai` when the grader result was accepted, `self` when the learner graded against the rubric. */
  by: "ai" | "self"
  score: number
  maxScore: number
  /** Why the learner graded themselves, when `by` is `self`. */
  reason?: "no_grader" | "grader_failed" | "low_confidence"
  /** The grader result (also for `low_confidence`, where it was shown as a reference). */
  result?: GradeResult
  /** Per criterion, when `by` is `self`. */
  ratings?: Record<string, CriterionStatus>
}

export type LufErrorCode = "unknown_block_type" | "expression_error" | "render_error" | "missing_figure" | "grading_failed"

export interface LufRenderError {
  code: LufErrorCode
  blockId?: string
  message: string
}

/** What `resolveSource` receives: a unit or block source, or just a chunk id from a Markdown link. */
export interface SourceTarget {
  chunk_id: string
  material_id?: string
  locator?: string
}

export interface UnitPlayerProps {
  /** A unit that passed `validateUnit`. The player never mutates it. */
  unit: LufUnit
  /** UI and number formatting locale (`de`, `en`). The unit content itself is never translated. */
  locale: string
  /** Receives `unit_started`, `block_answered` and `unit_finished`. Persisting them is the caller's job. */
  onEvent?: (event: LufEvent) => void
  /** Grades an open block (F13). Without it the learner self-grades against the rubric. */
  gradeOpenBlock?: GradeOpenBlock
  /** Called once per open block when it has its final grading (AI or self). */
  onGrading?: (record: GradingRecord) => void
  /** The learner disputes an AI grading. The button is only shown when this is passed. */
  onDispute?: (blockId: string, result: GradeResult) => void
  /** Image of a figure crop. Return nothing when it is unavailable; a placeholder is shown. */
  renderFigure?: (figureId: string, alt: string) => ReactNode
  /** In-app target of a source (a path starting with `/`). Without a target the pill is not a link. */
  resolveSource?: (source: SourceTarget) => string | undefined
  /** Speech-to-text capability. Returns the transcript to append, or nothing. "Speak instead" shows only with this. */
  onSpeak?: (info: { blockId: string; locale: string }) => Promise<string | null | undefined | void>
  /** Unknown block types, expression errors, render errors, missing figures and grader failures. */
  onError?: (error: LufRenderError) => void
  /** Rendered once the unit is finished: the single follow-up action (for example a link back to the plan). */
  finishedAction?: ReactNode
  /** Enables inline and block LaTeX in text. Default true (course profile notation `latex`). */
  latex?: boolean
  /** Clock, for tests. Default `Date.now`. */
  clock?: () => number
}
