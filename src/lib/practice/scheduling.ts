/**
 * From an attempt to a new FSRS memory state (concept 7.4). Pure; the DB side
 * is memory.ts. The scheduler is the 1.x one (src/lib/learning/fsrs.ts:
 * ts-fsrs, default parameters, fuzz on), so a migrated card keeps exactly the
 * behaviour it had in 1.x.
 *
 * The one rating rule lives in src/lib/luf/rating.ts; `ratingFromResult`
 * (src/lib/model) is its adapter for stored attempts.
 */
import {
  FIRST_LEARNING_STEP_MINUTES,
  scheduleReview,
  type CardSchedulingFields,
} from "@/lib/learning/fsrs"
import { FSRS_RATINGS, ratingFromResult, type AttemptConfidence, type FsrsRating } from "@/lib/model"

export type MemoryFields = CardSchedulingFields

/** The decision for one attempt before it touches a memory state. */
export type ScheduleDecision =
  | {
      affects: true
      /** The 7.4 rating of the result (or the learner's own on a card). */
      rating: FsrsRating
      /** 1 when "sure" and not fully correct: see `applyRating`. */
      extraShortenSteps: 0 | 1
      calibrationFlag: boolean
    }
  | {
      affects: false
      reason: "unscored" | "ungraded" | "explore" | "deferred_to_unit"
    }

/**
 * Decides whether and how an attempt rates its knowledge elements.
 * - `learnerRating` (cards: again/hard/good/easy chosen by the learner) wins.
 * - `scored: false` (unscored block, `explore` step) never touches the schedule.
 * - a null score is an open answer waiting for its grading.
 */
export function decideSchedule(input: {
  learnerRating?: FsrsRating | null
  scored?: boolean
  score: number | null
  maxScore: number | null
  attemptNo?: number
  confidence?: AttemptConfidence | null
}): ScheduleDecision {
  if (input.learnerRating != null) {
    return { affects: true, rating: input.learnerRating, extraShortenSteps: 0, calibrationFlag: false }
  }
  if (input.scored === false) return { affects: false, reason: "unscored" }
  if (input.score == null || input.maxScore == null) return { affects: false, reason: "ungraded" }
  const r = ratingFromResult({
    score: input.score,
    maxScore: input.maxScore,
    attemptNo: input.attemptNo ?? 1,
    confidence: input.confidence ?? null,
  })
  return {
    affects: true,
    rating: r.rating,
    extraShortenSteps: r.overconfident ? 1 : 0,
    calibrationFlag: r.overconfident,
  }
}

/**
 * The rating actually given to FSRS. "Sure and wrong shortens the next
 * interval by one extra step" (7.4) is defined as one grade further down the
 * again < hard < good ladder: good → hard, hard → again. `again` has no lower
 * grade; see `applyRating` for its extra step.
 */
export function effectiveRating(rating: FsrsRating, extraShortenSteps: 0 | 1): FsrsRating {
  if (extraShortenSteps === 0) return rating
  if (rating === FSRS_RATINGS.easy) return FSRS_RATINGS.good
  if (rating === FSRS_RATINGS.good) return FSRS_RATINGS.hard
  return FSRS_RATINGS.again
}

/**
 * Applies one rating at the learner's time `at` (never the sync time).
 *
 * Extra step (sure and wrong): the effective rating is one grade lower
 * (`effectiveRating`). When the result already was `again`, FSRS schedules the
 * (re)learning step and the extra step moves the due date to the first
 * learning step (1 minute after `at`) instead — the element comes back in the
 * same session. Stability, difficulty and counters stay as FSRS computed them.
 */
export function applyRating(
  fields: MemoryFields,
  rating: FsrsRating,
  at: Date,
  extraShortenSteps: 0 | 1 = 0
): { fields: MemoryFields; appliedRating: FsrsRating } {
  const applied = effectiveRating(rating, extraShortenSteps)
  const next = scheduleReview(fields, applied, at)
  if (extraShortenSteps === 1 && rating === FSRS_RATINGS.again) {
    const firstStep = new Date(at.getTime() + FIRST_LEARNING_STEP_MINUTES * 60_000)
    if (next.due.getTime() > firstStep.getTime()) {
      return { fields: { ...next, due: firstStep, scheduledDays: 0 }, appliedRating: applied }
    }
  }
  return { fields: next, appliedRating: applied }
}

/** Lowest of several ratings (several blocks of one unit hit one element). */
export function lowestRating(ratings: readonly FsrsRating[]): FsrsRating | null {
  if (ratings.length === 0) return null
  return ratings.reduce((a, b) => (b < a ? b : a))
}

/** FSRS fields of a state that has never been reviewed. */
export function emptyMemory(due: Date): MemoryFields {
  return {
    due,
    stability: 0,
    difficulty: 0,
    elapsedDays: 0,
    scheduledDays: 0,
    learningSteps: 0,
    reps: 0,
    lapses: 0,
    state: 0,
    lastReview: null,
  }
}

/** Field-by-field equality of two FSRS states (migration checksum, dual-write). */
export function sameMemory(a: MemoryFields, b: MemoryFields): boolean {
  return (
    a.due.getTime() === b.due.getTime() &&
    a.stability === b.stability &&
    a.difficulty === b.difficulty &&
    a.elapsedDays === b.elapsedDays &&
    a.scheduledDays === b.scheduledDays &&
    a.learningSteps === b.learningSteps &&
    a.reps === b.reps &&
    a.lapses === b.lapses &&
    a.state === b.state &&
    (a.lastReview?.getTime() ?? null) === (b.lastReview?.getTime() ?? null)
  )
}

export function pickMemory(row: MemoryFields): MemoryFields {
  return {
    due: row.due,
    stability: row.stability,
    difficulty: row.difficulty,
    elapsedDays: row.elapsedDays,
    scheduledDays: row.scheduledDays,
    learningSteps: row.learningSteps,
    reps: row.reps,
    lapses: row.lapses,
    state: row.state,
    lastReview: row.lastReview,
  }
}

/**
 * Max clock skew accepted for client timestamps. A later `attemptedAt` is
 * rejected (never clamped): offline reviews keep the time they happened.
 */
export const MAX_CLIENT_SKEW_MS = 5 * 60_000

export class AttemptTimeError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "AttemptTimeError"
  }
}

export function assertAttemptTime(attemptedAt: Date, now: Date = new Date()): void {
  if (!(attemptedAt instanceof Date) || Number.isNaN(attemptedAt.getTime())) {
    throw new AttemptTimeError("attemptedAt is not a valid time")
  }
  if (attemptedAt.getTime() > now.getTime() + MAX_CLIENT_SKEW_MS) {
    throw new AttemptTimeError("attemptedAt lies in the future")
  }
}
