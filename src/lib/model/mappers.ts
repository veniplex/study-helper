/**
 * Pure mappers of the 2.0 data model: concept rules that are plain code
 * (7.4 rating mapping, the source rule, locator labels) and the 1.x → 2.0
 * field mappings the data-migration job applies. No DB access here.
 */
import type { ExtractionStatus } from "@/db/schema/materials"
import type { GoalType, QuestionKind } from "@/db/schema"
import {
  CHUNK_LEVELS,
  FSRS_RATINGS,
  type AttemptConfidence,
  type ConceptMaterialStatus,
  type ContentOrigin,
  type ExamFormat,
  type FsrsRating,
  type LocatorKind,
} from "./enums"
import type { CardPayload, ChunkLocator, QuestionPayload } from "./types"
import { adjustForConfidence, ratingForOutcome } from "@/lib/luf/rating"

/**
 * "No source, no visibility" (principle 2, 9.4) applies to generated content
 * and to questions taken from past exams. Legacy, Anki and hand-written
 * objects are visible without sources.
 */
export function requiresSources(origin: ContentOrigin): boolean {
  return origin === "generated" || origin === "original_exam"
}

export function isLeafChunk(level: number): boolean {
  return level === CHUNK_LEVELS.leaf
}

/** Collapses the pipeline's finer extraction status into the concept's four. */
export function toConceptMaterialStatus(status: ExtractionStatus): ConceptMaterialStatus {
  switch (status) {
    case "pending":
      return "uploaded"
    case "extracting":
    case "embedding":
    case "summarizing":
      return "processing"
    case "ready":
    case "skipped":
      return "mapped"
    case "failed":
      return "failed"
  }
}

/**
 * Best-effort exam format for a 1.x goal. Only `oral_exam` is unambiguous;
 * a plain `exam` stays null until F04/F05 or the learner sets it.
 */
export function examFormatFromGoalType(type: GoalType): ExamFormat | null {
  switch (type) {
    case "oral_exam":
      return "oral"
    case "term_paper":
      return "essay"
    default:
      return null
  }
}

const LOCATOR_PREFIX: Record<LocatorKind, [string, string]> = {
  page: ["p.", "pp."],
  slide: ["slide", "slides"],
  line: ["line", "lines"],
  timestamp: ["", ""],
}

function formatSeconds(total: number): string {
  const s = Math.max(0, Math.floor(total))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const sec = String(s % 60).padStart(2, "0")
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${sec}` : `${m}:${sec}`
}

/** Builds a locator with its display label ("slide 12", "pp. 4–5", "1:02:03"). */
export function makeLocator(kind: LocatorKind, start: number, end?: number): ChunkLocator {
  const range = end !== undefined && end !== start
  let label: string
  if (kind === "timestamp") {
    label = range ? `${formatSeconds(start)}–${formatSeconds(end)}` : formatSeconds(start)
  } else {
    const [one, many] = LOCATOR_PREFIX[kind]
    label = range ? `${many} ${start}–${end}` : `${one} ${start}`
  }
  return range ? { kind, start, end, label } : { kind, start, label }
}

export type ScoredResult = {
  /** Points reached and possible; for closed all-or-nothing blocks 0/1 or 1/1. */
  score: number
  maxScore: number
  /** 1-based attempt on which this result was reached. */
  attemptNo: number
  confidence?: AttemptConfidence | null
}

export type RatingDecision = {
  rating: FsrsRating
  /** "Sure" but wrong: the scheduler shortens one extra step and counts it for calibration. */
  overconfident: boolean
}

/**
 * Section 7.4, the one rating rule of the codebase. It delegates to the LUF
 * library (`ratingForOutcome` + `adjustForConfidence` in src/lib/luf/rating.ts),
 * so items, unit blocks and the scheduler cannot drift apart:
 * correct on the first attempt or ≥ 80 % → good; correct on a later attempt or
 * 50–79 % → hard; otherwise again. "Correct" means full marks. `easy` is never
 * derived — only the learner sets it on cards. `overconfident` is "sure" and
 * not fully correct (the calibration flag). `guess` counts as not sure.
 */
export function ratingFromResult(result: ScoredResult): RatingDecision {
  const outcome = {
    correct: result.maxScore > 0 && result.score >= result.maxScore,
    score: result.score,
    maxScore: result.maxScore,
    attempts: Math.max(1, result.attemptNo),
  }
  const confidence = result.confidence == null ? undefined : result.confidence === "sure" ? "sure" : "unsure"
  const adjusted = adjustForConfidence(ratingForOutcome(outcome), outcome, confidence)
  return { rating: FSRS_RATINGS[adjusted.rating], overconfident: adjusted.calibrationFlag }
}

/** Stable key linking a 2.0 row to the 1.x row it was migrated from. */
export type LegacySource = "flashcard" | "question" | "review_log" | "answer_log"

export function legacyRef(source: LegacySource, id: string): string {
  return `${source}:${id}`
}

export function parseLegacyRef(ref: string): { source: LegacySource; id: string } | null {
  const i = ref.indexOf(":")
  if (i <= 0) return null
  const source = ref.slice(0, i)
  if (!["flashcard", "question", "review_log", "answer_log"].includes(source)) return null
  return { source: source as LegacySource, id: ref.slice(i + 1) }
}

/** FSRS fields shared 1:1 by `flashcard` and `memory_state`. */
export type FsrsFields = {
  due: Date
  stability: number
  difficulty: number
  elapsedDays: number
  scheduledDays: number
  learningSteps: number
  reps: number
  lapses: number
  state: number
  lastReview: Date | null
}

/** Copies a flashcard's scheduling state into memory_state columns unchanged. */
export function memoryStateFromFlashcard(card: FsrsFields): FsrsFields {
  return {
    due: card.due,
    stability: card.stability,
    difficulty: card.difficulty,
    elapsedDays: card.elapsedDays,
    scheduledDays: card.scheduledDays,
    learningSteps: card.learningSteps,
    reps: card.reps,
    lapses: card.lapses,
    state: card.state,
    lastReview: card.lastReview,
  }
}

export function legacyCardPayload(card: { front: string; back: string }): CardPayload {
  return { front: card.front, back: card.back }
}

/**
 * 1.x question → one LUF input block. Multiple choice becomes `choice` with
 * option ids "0".."n-1" (the old index), free text becomes `short_answer`
 * whose reference answer seeds a one-criterion rubric.
 */
export function legacyQuestionPayload(q: {
  id: string
  kind: QuestionKind
  prompt: string
  options: string[] | null
  correctIndex: number | null
  referenceAnswer: string | null
  explanation: string | null
}): QuestionPayload {
  const explanation = q.explanation ?? undefined
  if (q.kind === "multiple_choice") {
    const options = (q.options ?? []).map((text, i) => ({ id: String(i), text }))
    return {
      block: {
        id: q.id,
        type: "choice",
        prompt: q.prompt,
        options,
        correct: q.correctIndex == null ? [] : [String(q.correctIndex)],
        multiple: false,
        scored: true,
      },
      ...(explanation ? { explanation } : {}),
    }
  }
  return {
    block: {
      id: q.id,
      type: "short_answer",
      prompt: q.prompt,
      rubric: q.referenceAnswer ? [{ id: "r1", text: q.referenceAnswer, points: 1 }] : [],
      scored: true,
    },
    ...(explanation ? { explanation } : {}),
  }
}
