import "server-only"
import { and, eq } from "drizzle-orm"
import { db } from "@/db"
import { attempt, knowledgeElement } from "@/db/schema"
import { explainGap, type ExplainContext, type ExplainResult } from "@/lib/llm/functions/explain-gap"
import type { GatewayError } from "@/lib/llm/types"
import { recordAttempt } from "@/lib/practice/attempts"
import { loadChunksByIds, loadProfile, sourceRefChunkIds, topicGradingChunks } from "./context"
import type { IntegrityVerdict } from "./integrity"
import type { AppliedDto } from "./service"

/**
 * `POST /api/explain` (F15): analyses the learner's explanation of one
 * knowledge element and records an attempt on that element: the key points give
 * a 0-100 score which 7.4's thresholds turn into good / hard / again
 * (`explainScore` in `recall-mapping.ts`). A repeat of the same `clientId`
 * returns the stored result without a model call or a second attempt.
 */

export type ExplainRun =
  | {
      kind: "checked"
      replay: boolean
      result: ExplainResult
      attemptId: string
      rating: number | null
      applied: AppliedDto[]
    }
  | { kind: "integrity"; verdict: IntegrityVerdict }
  | { kind: "error"; error: GatewayError }

export type RunExplainOptions = {
  clientId?: string
  ctx?: Partial<ExplainContext>
  explain?: typeof explainGap
  now?: Date
}

/** Null for an unknown element or one of another user. */
export async function runExplain(userId: string, elementId: string, text: string, opts: RunExplainOptions = {}): Promise<ExplainRun | null> {
  const [el] = await db
    .select()
    .from(knowledgeElement)
    .where(and(eq(knowledgeElement.id, elementId), eq(knowledgeElement.userId, userId), eq(knowledgeElement.status, "ready")))
  if (!el) return null
  const clientId = opts.clientId ?? crypto.randomUUID()
  const key = `explain:${clientId}`

  const [prior] = await db
    .select({ id: attempt.id, answer: attempt.answer, rating: attempt.rating })
    .from(attempt)
    .where(and(eq(attempt.userId, userId), eq(attempt.idempotencyKey, key)))
  const stored = prior?.answer as { kind?: string; result?: ExplainResult } | null | undefined
  if (prior && stored?.kind === "explain" && stored.result) {
    return { kind: "checked", replay: true, result: stored.result, attemptId: prior.id, rating: prior.rating, applied: [] }
  }

  let chunks = await loadChunksByIds(userId, await sourceRefChunkIds(userId, [{ ownerType: "knowledge_element", ownerId: elementId }]))
  if (chunks.length === 0) chunks = await topicGradingChunks(userId, el.topicId, 6)
  const profile = await loadProfile(el.moduleId)
  const run = opts.explain ?? explainGap
  const out = await run(
    { element: { id: el.id, title: el.title, statement: el.statement, type: el.type, details: el.details }, chunks, explanation: text, profile },
    { userId, moduleId: el.moduleId, ...opts.ctx }
  )
  if (!out.ok) return { kind: "error", error: out.error }
  if (out.kind === "integrity") return { kind: "integrity", verdict: out.verdict }

  const result = out.envelope.result
  const r = await recordAttempt(
    {
      userId,
      ownerType: "knowledge_element",
      ownerId: elementId,
      answer: { kind: "explain", text, result },
      score: result.score,
      maxScore: result.maxScore,
      attemptedAt: opts.now ?? new Date(),
      idempotencyKey: key,
    },
    { now: opts.now }
  )
  return {
    kind: "checked",
    replay: false,
    result,
    attemptId: r.attemptId,
    rating: r.rating,
    applied: r.applied.map((a) => ({ knowledgeElementId: a.knowledgeElementId, rating: a.rating, due: a.due.toISOString() })),
  }
}
