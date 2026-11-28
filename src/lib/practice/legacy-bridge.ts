/**
 * Dual-write during the 1.x → 2.0 transition (data-model "Write-through").
 *
 * The 1.x actions stay the UI's entry points until the screens move to the
 * new model. These helpers are what `reviewCard` (deck-actions.ts) and
 * `submitAttempt` (quiz-actions.ts) call, so that a review or answer on a
 * card/question that the migration job has already copied into an `item`
 * also goes through `recordAttempt` — in the same transaction — and
 * `memory_state` stays in step with `flashcard`.
 *
 * Keys: a review's attempt uses `review_log:<review_log.id>` and an answer's
 * `answer_log:<answer_log.id>` — the same keys the migration job derives — so
 * the job and the dual-write can never both create the attempt, and stats can
 * tell migrated legacy rows from not-yet-migrated ones.
 */
import { and, eq, inArray } from "drizzle-orm"
import { db as appDb } from "@/db"
import { deck, flashcard, item, reviewLog } from "@/db/schema"
import { scheduleReview, type ReviewRating } from "@/lib/learning/fsrs"
import { legacyRef } from "@/lib/model"
import { recordAttempt, type RecordAttemptResult } from "./attempts"
import type { Tx } from "./db"
import { assertAttemptTime, pickMemory } from "./scheduling"

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export type ReviewLegacyCardInput = {
  userId: string
  cardId: string
  rating: ReviewRating
  /** When the learner reviewed (offline outbox v2); defaults to now. */
  reviewedAt?: Date
  /** Client-generated review id (outbox v2): becomes review_log.id, so a replay is a no-op. */
  clientId?: string
}

export type ReviewLegacyCardResult = {
  nextDue: Date
  /** The client id was seen before: nothing changed. */
  replay: boolean
  /** The card has a 2.0 item; memory_state was written too. */
  migrated: boolean
  /** The review is older than the card's last review: logged, schedule untouched. */
  outOfOrder: boolean
  reviewLogId: string
  attempt?: RecordAttemptResult
}

/**
 * The 1.x review (`reviewCard`) as one transaction: locks the flashcard row,
 * appends `review_log`, updates the FSRS columns (scheduled from `reviewedAt`)
 * and, for a migrated card, records the attempt and its memory state.
 * Fixes the 1.x read-modify-write without lock or transaction.
 */
export async function reviewLegacyCard(
  input: ReviewLegacyCardInput,
  opts: { db?: typeof appDb; now?: Date } = {}
): Promise<ReviewLegacyCardResult> {
  const now = opts.now ?? new Date()
  const reviewedAt = input.reviewedAt ?? now
  assertAttemptTime(reviewedAt, now)
  if (input.clientId != null && !UUID_RE.test(input.clientId)) throw new Error("invalid client id")
  if (![1, 2, 3, 4].includes(input.rating)) throw new Error("invalid rating")
  const database = opts.db ?? appDb
  return database.transaction(async (tx) => {
    const [locked] = await tx
      .select({ card: flashcard })
      .from(flashcard)
      .innerJoin(deck, eq(deck.id, flashcard.deckId))
      .where(and(eq(flashcard.id, input.cardId), eq(deck.userId, input.userId)))
      .for("update", { of: flashcard })
    if (!locked) throw new Error("Not found")
    const card = locked.card

    const reviewLogId = input.clientId ?? crypto.randomUUID()
    const logged = await tx
      .insert(reviewLog)
      .values({ id: reviewLogId, cardId: card.id, userId: input.userId, rating: input.rating, reviewedAt })
      .onConflictDoNothing({ target: reviewLog.id })
      .returning({ id: reviewLog.id })
    if (logged.length === 0) {
      const [prior] = await tx.select().from(reviewLog).where(eq(reviewLog.id, reviewLogId))
      if (!prior || prior.userId !== input.userId || prior.cardId !== card.id) throw new Error("client id conflict")
      return { nextDue: card.due, replay: true, migrated: false, outOfOrder: false, reviewLogId }
    }

    const [migrated] = await tx
      .select({ id: item.id })
      .from(item)
      .where(and(eq(item.legacyRef, legacyRef("flashcard", card.id)), eq(item.userId, input.userId)))
    if (migrated) {
      const result = await recordAttempt(
        {
          userId: input.userId,
          ownerType: "item",
          ownerId: migrated.id,
          answer: { rating: input.rating },
          score: input.rating >= 2 ? 1 : 0,
          maxScore: 1,
          learnerRating: input.rating,
          attemptedAt: reviewedAt,
          idempotencyKey: `review_log:${reviewLogId}`,
        },
        { tx, now }
      )
      const [after] = await tx.select({ due: flashcard.due }).from(flashcard).where(eq(flashcard.id, card.id))
      return {
        nextDue: after?.due ?? card.due,
        replay: false,
        migrated: true,
        outOfOrder: result.skipped === "out_of_order",
        reviewLogId,
        attempt: result,
      }
    }

    if (card.lastReview && reviewedAt.getTime() < card.lastReview.getTime()) {
      return { nextDue: card.due, replay: false, migrated: false, outOfOrder: true, reviewLogId }
    }
    const updated = scheduleReview(pickMemory(card), input.rating, reviewedAt)
    await tx.update(flashcard).set(updated).where(eq(flashcard.id, card.id))
    return { nextDue: updated.due, replay: false, migrated: false, outOfOrder: false, reviewLogId }
  })
}

export type LegacyQuizAnswer = {
  answerLogId: string
  questionId: string
  answer: string
  correct: boolean
  /** false: free text that could not be graded (no AI) — stored ungraded. */
  graded: boolean
}

/**
 * Called by `submitAttempt` inside its transaction, after the answer_log rows
 * are inserted: every answer to a migrated question is also recorded as an
 * attempt on its item (score 1/0, ungraded free text with a null score, which
 * `applyGrading` completes later). Returns how many were written through.
 */
export async function recordLegacyQuizAnswers(
  tx: Tx,
  input: { userId: string; attemptedAt: Date; answers: LegacyQuizAnswer[] }
): Promise<number> {
  if (input.answers.length === 0) return 0
  const refs = input.answers.map((a) => legacyRef("question", a.questionId))
  const items = await tx
    .select({ id: item.id, legacyRef: item.legacyRef })
    .from(item)
    .where(and(eq(item.userId, input.userId), inArray(item.legacyRef, refs)))
  const byRef = new Map(items.map((i) => [i.legacyRef, i.id]))
  let written = 0
  for (const a of input.answers) {
    const itemId = byRef.get(legacyRef("question", a.questionId))
    if (!itemId) continue
    await recordAttempt(
      {
        userId: input.userId,
        ownerType: "item",
        ownerId: itemId,
        answer: { text: a.answer },
        score: a.graded ? (a.correct ? 1 : 0) : null,
        maxScore: 1,
        attemptedAt: input.attemptedAt,
        idempotencyKey: `answer_log:${a.answerLogId}`,
      },
      { tx }
    )
    written++
  }
  return written
}
