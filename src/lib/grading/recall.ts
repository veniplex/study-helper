import "server-only"
import { and, eq } from "drizzle-orm"
import { db } from "@/db"
import { attempt, outlineTopic } from "@/db/schema"
import { getTopicDetail } from "@/lib/knowledge/queries"
import {
  attemptsForRecall,
  checkFreeRecall,
  type FreeRecallContext,
  type RecallResult,
} from "@/lib/llm/functions/check-free-recall"
import type { IntegrityVerdict } from "./integrity"
import { recordAttempt } from "@/lib/practice/attempts"
import type { GatewayError } from "@/lib/llm/types"
import { loadProfile, topicGradingChunks } from "./context"
import type { AppliedDto } from "./service"

/**
 * `POST /api/recall` (F14): checks a brain dump against a topic and records
 * the attempts the result implies (rules in `recall-mapping.ts`):
 * covered elements get a `good`-equivalent attempt, wrong ones `again`, missed ones
 * none; one unscored attempt on the topic keeps the whole check, including the
 * result, as history. A repeat of the same `clientId` returns the stored result
 * without a model call and without new attempts.
 */

export type RecallAttemptDto = {
  elementId: string
  rating: "good" | "again"
  attemptId: string
  applied: AppliedDto[]
}

export type RecallRun =
  | {
      kind: "checked"
      replay: boolean
      result: RecallResult
      attempts: RecallAttemptDto[]
      topicAttemptId: string
    }
  | { kind: "integrity"; verdict: IntegrityVerdict }
  | { kind: "error"; error: GatewayError }

type StoredRecall = { kind: "free_recall"; result: RecallResult; attempts: RecallAttemptDto[] }

export type RunRecallOptions = {
  clientId?: string
  ctx?: Partial<FreeRecallContext>
  /** Test seam. */
  check?: typeof checkFreeRecall
  now?: Date
}

/** Null for an unknown topic or one of another user. */
export async function runRecall(userId: string, topicId: string, text: string, opts: RunRecallOptions = {}): Promise<RecallRun | null> {
  const [topic] = await db
    .select({ id: outlineTopic.id, moduleId: outlineTopic.moduleId })
    .from(outlineTopic)
    .where(and(eq(outlineTopic.id, topicId), eq(outlineTopic.userId, userId)))
  if (!topic) return null
  const clientId = opts.clientId ?? crypto.randomUUID()
  const topicKey = `recall:${clientId}:topic`

  const [prior] = await db
    .select({ id: attempt.id, answer: attempt.answer })
    .from(attempt)
    .where(and(eq(attempt.userId, userId), eq(attempt.idempotencyKey, topicKey)))
  const stored = prior?.answer as ({ kind?: string } & Partial<StoredRecall>) | null | undefined
  if (prior && stored?.kind === "free_recall" && stored.result) {
    return { kind: "checked", replay: true, result: stored.result, attempts: stored.attempts ?? [], topicAttemptId: prior.id }
  }

  const detail = await getTopicDetail(userId, topicId)
  if (!detail) return null
  const profile = await loadProfile(topic.moduleId)
  const chunks = await topicGradingChunks(userId, topicId, 10)
  const check = opts.check ?? checkFreeRecall
  const out = await check(
    {
      topicTitle: detail.topic.title,
      elements: detail.elements.map((e) => ({ id: e.id, title: e.title, statement: e.statement })),
      chunks,
      dump: text,
      profile,
    },
    { userId, moduleId: topic.moduleId, ...opts.ctx }
  )
  if (!out.ok) return { kind: "error", error: out.error }
  if (out.kind === "integrity") return { kind: "integrity", verdict: out.verdict }

  const result = out.envelope.result
  const attemptedAt = opts.now ?? new Date()
  const attempts: RecallAttemptDto[] = []
  for (const plan of attemptsForRecall(result)) {
    const quote = [...result.covered, ...result.wrong].find((x) => x.elementId === plan.elementId)?.quote ?? null
    const r = await recordAttempt(
      {
        userId,
        ownerType: "knowledge_element",
        ownerId: plan.elementId,
        answer: { kind: "free_recall", topicId, quote },
        score: plan.score,
        maxScore: plan.maxScore,
        attemptedAt,
        idempotencyKey: `recall:${clientId}:${plan.elementId}`,
      },
      { now: opts.now }
    )
    attempts.push({
      elementId: plan.elementId,
      rating: plan.rating as "good" | "again",
      attemptId: r.attemptId,
      applied: r.applied.map((a) => ({ knowledgeElementId: a.knowledgeElementId, rating: a.rating, due: a.due.toISOString() })),
    })
  }
  const topicAttempt = await recordAttempt(
    {
      userId,
      ownerType: "topic",
      ownerId: topicId,
      answer: { kind: "free_recall", topicId, text, result, attempts } satisfies StoredRecall & { topicId: string; text: string },
      score: result.covered.length,
      maxScore: result.covered.length + result.missed.length + result.wrong.length,
      attemptedAt,
      idempotencyKey: topicKey,
      scored: false,
    },
    { now: opts.now }
  )
  return { kind: "checked", replay: false, result, attempts, topicAttemptId: topicAttempt.attemptId }
}
