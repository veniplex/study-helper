/**
 * Open-answer grading hook (concept 7.3). Open answers are stored ungraded
 * (`attempt.score` null, `graded_at` null). When a grading arrives the attempt
 * is completed exactly once — the documented exception to append-only — and
 * its rating is applied to the memory state. Later gradings (re-grade,
 * self-grade after a dispute) are stored as new `grading` rows; the newest
 * one is authoritative for display and readiness, but the schedule is not
 * replayed (the memory state has moved on since).
 *
 * Rules:
 * - An AI grading with confidence < 0.6 is stored but does not complete the
 *   attempt: the UI offers self-grading, and the self-grade completes it.
 * - A disputed grading excludes the attempt's element from readiness until a
 *   newer, non-disputed grading (re-grade or self-grade) exists.
 *
 * The model call (F13) is a later package; it calls `applyGrading` with an
 * `OpenAnswerGradingSubmission`. Nothing here talks to a model.
 */
import { and, desc, eq, isNull } from "drizzle-orm"
import { db as appDb } from "@/db"
import { attempt, grading, item, itemElement } from "@/db/schema"
import type { Grader, GradingResult } from "@/lib/model"
import { inTransaction, type Tx } from "./db"
import { PracticeNotFoundError, type AppliedRating } from "./attempts"
import { lockMemoryStates, writeMemoryState } from "./memory"
import { applyRating, decideSchedule, pickMemory } from "./scheduling"

/** Below this model confidence the AI score is not final (7.3). */
export const SELF_GRADE_CONFIDENCE = 0.6

/** What F13 (or a self-grade) hands back for one attempt. */
export type OpenAnswerGradingSubmission = {
  result: GradingResult
  grader: Grader
  model?: string | null
  promptVersion?: string | null
  cacheKey?: string | null
}

/** The interface the F13 package implements. */
export type OpenAnswerGrader = (input: {
  attemptId: string
  blockId: string | null
  answer: unknown
}) => Promise<OpenAnswerGradingSubmission>

export type ApplyGradingResult = {
  gradingId: string
  /** The attempt was completed by this grading (first final grading). */
  completed: boolean
  /** Low-confidence AI grading: waiting for the learner's self-grade. */
  awaitingSelfGrade: boolean
  applied: AppliedRating[]
}

async function elementsOf(tx: Tx, a: typeof attempt.$inferSelect): Promise<string[]> {
  if (a.ownerType === "item") {
    const links = await tx
      .select({ ke: itemElement.knowledgeElementId })
      .from(itemElement)
      .innerJoin(item, eq(item.id, itemElement.itemId))
      .where(eq(itemElement.itemId, a.ownerId))
    return links.map((l) => l.ke).sort()
  }
  if (a.ownerType === "unit" && a.blockId) {
    const links = await tx
      .select({ ke: itemElement.knowledgeElementId })
      .from(itemElement)
      .where(and(eq(itemElement.unitId, a.ownerId), eq(itemElement.blockId, a.blockId)))
    return links.map((l) => l.ke).sort()
  }
  if (a.ownerType === "knowledge_element") return [a.ownerId]
  return a.knowledgeElementId ? [a.knowledgeElementId] : []
}

/**
 * Stores a grading for an attempt of `userId` and, when it is the first final
 * one, fills the attempt's score/rating/graded_at and applies the rating.
 */
export async function applyGrading(
  userId: string,
  attemptId: string,
  submission: OpenAnswerGradingSubmission,
  opts: { tx?: Tx; now?: Date; db?: typeof appDb } = {}
): Promise<ApplyGradingResult> {
  const { result } = submission
  if (!(result.maxScore > 0) || result.score < 0 || result.score > result.maxScore) {
    throw new Error("grading score out of range")
  }
  const now = opts.now ?? new Date()
  return inTransaction(opts.db ?? appDb, opts.tx, async (tx) => {
    const [a] = await tx
      .select()
      .from(attempt)
      .where(and(eq(attempt.id, attemptId), eq(attempt.userId, userId)))
      .for("update")
    if (!a) throw new PracticeNotFoundError("attempt")

    const [g] = await tx
      .insert(grading)
      .values({
        attemptId,
        grader: submission.grader,
        result,
        score: result.score,
        maxScore: result.maxScore,
        model: submission.model ?? null,
        promptVersion: submission.promptVersion ?? null,
        confidence: submission.grader === "ai" ? result.confidence : null,
        cacheKey: submission.cacheKey ?? null,
      })
      .returning({ id: grading.id })

    const awaitingSelfGrade = submission.grader === "ai" && result.confidence < SELF_GRADE_CONFIDENCE
    if (a.gradedAt != null || awaitingSelfGrade) {
      return { gradingId: g!.id, completed: false, awaitingSelfGrade, applied: [] }
    }

    const decision = decideSchedule({
      score: result.score,
      maxScore: result.maxScore,
      attemptNo: a.attemptNo,
      confidence: a.confidence,
    })
    const elementIds = await elementsOf(tx, a)
    const applied: AppliedRating[] = []
    let rating: number | null = null
    if (decision.affects && elementIds.length > 0) {
      const states = await lockMemoryStates(tx, userId, elementIds, a.attemptedAt)
      const late = [...states.values()].some((s) => s.lastReview && a.attemptedAt < s.lastReview)
      // The answer was given at attempted_at; FSRS applies it as of then
      // unless a later review already moved the state (then: history only).
      if (!late) {
        for (const ke of elementIds) {
          const s = states.get(ke)!
          const r = applyRating(pickMemory(s), decision.rating, a.attemptedAt, decision.extraShortenSteps)
          await writeMemoryState(tx, s.id, r.fields, r.appliedRating)
          applied.push({ knowledgeElementId: ke, rating: r.appliedRating, due: r.fields.due })
          rating = r.appliedRating
        }
      }
    }
    // The one allowed update of an attempt: exactly once (graded_at IS NULL).
    const done = await tx
      .update(attempt)
      .set({ score: result.score, maxScore: result.maxScore, rating, gradedAt: now })
      .where(and(eq(attempt.id, attemptId), isNull(attempt.gradedAt)))
      .returning({ id: attempt.id })
    return { gradingId: g!.id, completed: done.length === 1, awaitingSelfGrade: false, applied }
  })
}

/** The learner grades their own answer (low AI confidence, or after a dispute). */
export function selfGrade(
  userId: string,
  attemptId: string,
  points: { score: number; maxScore: number },
  opts: { tx?: Tx; now?: Date; db?: typeof appDb } = {}
): Promise<ApplyGradingResult> {
  return applyGrading(
    userId,
    attemptId,
    {
      grader: "self",
      result: {
        score: points.score,
        maxScore: points.maxScore,
        criteria: [],
        feedback: { right: null, missing: null, wrong: null },
        sources: [],
        confidence: 1,
      },
    },
    opts
  )
}

/** One-tap dispute of a grading (7.3). Only the newest grading of an attempt can be disputed. */
export async function disputeGrading(
  userId: string,
  gradingId: string,
  opts: { now?: Date; db?: typeof appDb } = {}
): Promise<{ disputed: boolean }> {
  const database = opts.db ?? appDb
  return database.transaction(async (tx) => {
    const [row] = await tx
      .select({ id: grading.id, attemptId: grading.attemptId })
      .from(grading)
      .innerJoin(attempt, eq(attempt.id, grading.attemptId))
      .where(and(eq(grading.id, gradingId), eq(attempt.userId, userId)))
    if (!row) throw new PracticeNotFoundError("grading")
    const [newest] = await tx
      .select({ id: grading.id })
      .from(grading)
      .where(eq(grading.attemptId, row.attemptId))
      .orderBy(desc(grading.createdAt), desc(grading.id))
      .limit(1)
    if (newest?.id !== gradingId) return { disputed: false }
    await tx
      .update(grading)
      .set({ disputed: true, disputedAt: opts.now ?? new Date() })
      .where(eq(grading.id, gradingId))
    return { disputed: true }
  })
}
