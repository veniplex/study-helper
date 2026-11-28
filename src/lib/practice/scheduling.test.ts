import { describe, expect, it } from "vitest"
import { adjustForConfidence, ratingForOutcome } from "@/lib/luf"
import { FSRS_RATINGS, ratingFromResult } from "@/lib/model"
import { scheduleReview } from "@/lib/learning/fsrs"
import {
  applyRating,
  assertAttemptTime,
  AttemptTimeError,
  decideSchedule,
  effectiveRating,
  emptyMemory,
  lowestRating,
  MAX_CLIENT_SKEW_MS,
} from "./scheduling"

const { again, hard, good, easy } = FSRS_RATINGS

/** Concept 7.4 as a table: score/max, attempt no, confidence → rating, calibration flag. */
const TABLE: [score: number, max: number, attemptNo: number, conf: "sure" | "unsure" | "guess" | null, rating: number, flag: boolean][] = [
  // correct on the first attempt → good
  [1, 1, 1, null, good, false],
  [1, 1, 1, "sure", good, false],
  // correct on a later attempt → hard
  [1, 1, 2, null, hard, false],
  [1, 1, 3, "sure", hard, false],
  [6, 6, 2, null, hard, false],
  // ≥ 80 % → good (any attempt)
  [8, 10, 1, null, good, false],
  [4, 5, 2, null, good, false],
  // 50–79 % → hard
  [7.9, 10, 1, null, hard, false],
  [5, 10, 1, null, hard, false],
  [3, 6, 1, "unsure", hard, false],
  // below 50 % / wrong after all attempts → again
  [4.9, 10, 1, null, again, false],
  [0, 1, 1, null, again, false],
  [0, 1, 3, null, again, false],
  [0, 0, 1, null, again, false],
  // "sure" and not fully correct → calibration flag
  [0, 1, 1, "sure", again, true],
  [3, 6, 1, "sure", hard, true],
  [9, 10, 1, "sure", good, true],
  // guess / unsure never flag
  [0, 1, 1, "guess", again, false],
  [0, 1, 1, "unsure", again, false],
]

describe("7.4 rating rule (one rule: luf/rating.ts, model adapter)", () => {
  it.each(TABLE)("%s/%s on attempt %s (%s) → %s", (score, maxScore, attemptNo, confidence, rating, flag) => {
    const r = ratingFromResult({ score, maxScore, attemptNo, confidence })
    expect(r.rating).toBe(rating)
    expect(r.overconfident).toBe(flag)
    // The model adapter and the LUF rule agree by construction; assert it.
    const outcome = { correct: maxScore > 0 && score >= maxScore, score, maxScore, attempts: attemptNo }
    const luf = adjustForConfidence(
      ratingForOutcome(outcome),
      outcome,
      confidence == null ? undefined : confidence === "sure" ? "sure" : "unsure"
    )
    expect(FSRS_RATINGS[luf.rating]).toBe(r.rating)
    expect(luf.calibrationFlag).toBe(r.overconfident)
  })

  it("never derives easy", () => {
    for (const [score, max, n, c] of TABLE) expect(ratingFromResult({ score, maxScore: max, attemptNo: n, confidence: c }).rating).not.toBe(easy)
  })
})

describe("decideSchedule", () => {
  it("uses the learner's own card rating, including easy", () => {
    expect(decideSchedule({ learnerRating: easy, score: null, maxScore: null })).toEqual({
      affects: true,
      rating: easy,
      extraShortenSteps: 0,
      calibrationFlag: false,
    })
  })
  it("leaves unscored blocks and ungraded open answers off the schedule", () => {
    expect(decideSchedule({ scored: false, score: 1, maxScore: 1 })).toEqual({ affects: false, reason: "unscored" })
    expect(decideSchedule({ score: null, maxScore: null })).toEqual({ affects: false, reason: "ungraded" })
  })
  it("sets one extra shortening step for sure-and-wrong", () => {
    const d = decideSchedule({ score: 0, maxScore: 1, confidence: "sure" })
    expect(d).toMatchObject({ affects: true, rating: again, extraShortenSteps: 1, calibrationFlag: true })
  })
})

describe("extra step (sure and wrong)", () => {
  const at = new Date("2026-11-01T10:00:00Z")
  const reviewed = scheduleReview(scheduleReview(emptyMemory(at), good, new Date("2026-10-01T10:00:00Z")), good, new Date("2026-10-05T10:00:00Z"))

  it("is one grade down the ladder", () => {
    expect(effectiveRating(good, 1)).toBe(hard)
    expect(effectiveRating(hard, 1)).toBe(again)
    expect(effectiveRating(again, 1)).toBe(again)
    expect(effectiveRating(good, 0)).toBe(good)
  })

  it("schedules good+extra exactly like hard", () => {
    const r = applyRating(reviewed, good, at, 1)
    expect(r.appliedRating).toBe(hard)
    expect(r.fields).toEqual(scheduleReview(reviewed, hard, at))
    expect(r.fields.due.getTime()).toBeLessThan(applyRating(reviewed, good, at, 0).fields.due.getTime())
  })

  it("on again, brings the element back after the first learning step (1 min)", () => {
    const plain = applyRating(reviewed, again, at, 0)
    const extra = applyRating(reviewed, again, at, 1)
    expect(plain.fields.due.getTime() - at.getTime()).toBe(10 * 60_000) // relearning step
    expect(extra.fields.due.getTime() - at.getTime()).toBe(60_000)
    // memory model untouched by the extra step
    expect(extra.fields.stability).toBe(plain.fields.stability)
    expect(extra.fields.lapses).toBe(plain.fields.lapses)
  })

  it("schedules from the learner's time, not now", () => {
    const old = new Date("2026-10-20T08:00:00Z")
    const r = applyRating(reviewed, good, old)
    expect(r.fields.lastReview?.getTime()).toBe(old.getTime())
  })
})

describe("lowestRating", () => {
  it("picks the lowest", () => {
    expect(lowestRating([good, hard, good])).toBe(hard)
    expect(lowestRating([])).toBeNull()
  })
})

describe("assertAttemptTime", () => {
  const now = new Date("2026-11-28T12:00:00Z")
  it("accepts the past and a small skew, rejects the future and junk", () => {
    expect(() => assertAttemptTime(new Date("2025-01-01T00:00:00Z"), now)).not.toThrow()
    expect(() => assertAttemptTime(new Date(now.getTime() + MAX_CLIENT_SKEW_MS), now)).not.toThrow()
    expect(() => assertAttemptTime(new Date(now.getTime() + MAX_CLIENT_SKEW_MS + 1), now)).toThrow(AttemptTimeError)
    expect(() => assertAttemptTime(new Date("nope"), now)).toThrow(AttemptTimeError)
  })
})
