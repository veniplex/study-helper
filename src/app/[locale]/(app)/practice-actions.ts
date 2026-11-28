"use server"

/**
 * Server actions of the 2.0 practice model (attempts, units, grading, Today).
 * Deterministic: none of these calls a model, so they keep working with the
 * AI switched off. Closed questions are re-scored here from the stored
 * answer (7.3: the server result is authoritative).
 */
import { revalidatePath } from "next/cache"
import { and, eq } from "drizzle-orm"
import { z } from "zod"
import { db } from "@/db"
import { item } from "@/db/schema"
import { requireSession } from "@/lib/auth/session"
import { isClosedBlock, scoreBlock, type LufBlock } from "@/lib/luf"
import { ATTEMPT_CONFIDENCES, type QuestionPayload } from "@/lib/model"
import { completeUnit, recordAttempt } from "@/lib/practice/attempts"
import { disputeGrading, selfGrade } from "@/lib/practice/grading"
import { getTodayQueue as loadTodayQueue } from "@/lib/practice/today-server"

const isoTime = z.iso.datetime({ offset: true })

const attemptSchema = z.object({
  ownerType: z.enum(["item", "unit", "knowledge_element"]),
  ownerId: z.string().min(1).max(100),
  blockId: z.string().max(100).nullish(),
  answer: z.unknown(),
  /** Client score: used only for unit blocks (scored by the renderer) and when the server cannot score. */
  score: z.number().min(0).nullish(),
  maxScore: z.number().positive().nullish(),
  attemptNo: z.number().int().min(1).max(50).optional(),
  confidence: z.enum(ATTEMPT_CONFIDENCES).nullish(),
  durationMs: z.number().int().min(0).max(24 * 3600_000).nullish(),
  attemptedAt: isoTime,
  idempotencyKey: z.uuid(),
  /** Cards: the learner's rating 1–4. */
  rating: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)]).nullish(),
  scored: z.boolean().optional(),
})

export async function submitPracticeAttempt(input: unknown) {
  const session = await requireSession()
  const data = attemptSchema.parse(input)
  let score = data.score ?? null
  let maxScore = data.maxScore ?? null
  if (data.ownerType === "item") {
    const [row] = await db
      .select({ kind: item.kind, payload: item.payload })
      .from(item)
      .where(and(eq(item.id, data.ownerId), eq(item.userId, session.user.id)))
    if (!row) throw new Error("Not found")
    if (row.kind === "card") {
      if (data.rating == null) throw new Error("rating required")
      score = data.rating >= 2 ? 1 : 0
      maxScore = 1
    } else {
      const block = (row.payload as QuestionPayload).block as unknown as LufBlock
      if (isClosedBlock(block)) {
        const r = scoreBlock(block, data.answer)
        score = r.score
        maxScore = r.maxScore
      } else {
        // Open answer: stored ungraded until a grading arrives.
        score = null
        maxScore = null
      }
    }
  }
  const result = await recordAttempt({
    userId: session.user.id,
    ownerType: data.ownerType,
    ownerId: data.ownerId,
    blockId: data.blockId ?? null,
    answer: data.answer,
    score,
    maxScore,
    attemptNo: data.attemptNo,
    confidence: data.confidence ?? null,
    durationMs: data.durationMs ?? null,
    attemptedAt: new Date(data.attemptedAt),
    idempotencyKey: data.idempotencyKey,
    learnerRating: data.rating ?? null,
    scored: data.scored,
  })
  revalidatePath("/")
  return {
    ok: true as const,
    attemptId: result.attemptId,
    replay: result.replay,
    score,
    maxScore,
    rating: result.rating,
    skipped: result.skipped ?? null,
    applied: result.applied.map((a) => ({ ...a, due: a.due.toISOString() })),
  }
}

const finishUnitSchema = z.object({
  unitId: z.string().min(1).max(100),
  startedAt: isoTime,
  finishedAt: isoTime,
  idempotencyKey: z.uuid(),
})

export async function finishUnit(input: unknown) {
  const session = await requireSession()
  const data = finishUnitSchema.parse(input)
  const result = await completeUnit({
    userId: session.user.id,
    unitId: data.unitId,
    startedAt: new Date(data.startedAt),
    finishedAt: new Date(data.finishedAt),
    idempotencyKey: data.idempotencyKey,
  })
  revalidatePath("/")
  return {
    ok: true as const,
    replay: result.replay,
    introduced: result.introduced,
    applied: result.applied.map((a) => ({ ...a, due: a.due.toISOString() })),
  }
}

const selfGradeSchema = z
  .object({ attemptId: z.string().min(1), score: z.number().min(0), maxScore: z.number().positive() })
  .refine((v) => v.score <= v.maxScore)

export async function selfGradeAttempt(input: unknown) {
  const session = await requireSession()
  const data = selfGradeSchema.parse(input)
  const r = await selfGrade(session.user.id, data.attemptId, { score: data.score, maxScore: data.maxScore })
  revalidatePath("/")
  return { ok: true as const, completed: r.completed, gradingId: r.gradingId }
}

export async function disputeGradingAction(gradingId: unknown) {
  const session = await requireSession()
  const r = await disputeGrading(session.user.id, z.string().min(1).parse(gradingId))
  revalidatePath("/")
  return { ok: true as const, disputed: r.disputed }
}

/** Today's session queue (same as GET /api/today). */
export async function getTodayQueue() {
  const session = await requireSession()
  return loadTodayQueue(session.user.id)
}
