import "server-only"
import { and, eq } from "drizzle-orm"
import { z } from "zod"
import { db } from "@/db"
import { unit } from "@/db/schema"
import {
  affectsSchedule,
  answerSchemas,
  isClosedBlock,
  isOpenBlock,
  resolveVariables,
  scoreBlock,
  walkBlocks,
  type LufUnit,
} from "@/lib/luf"
import { ATTEMPT_CONFIDENCES } from "@/lib/model"
import { AttemptTimeError } from "@/lib/practice/scheduling"
import { completeUnit, PracticeNotFoundError, recordAttempt } from "@/lib/practice/attempts"
import {
  gradeInlineOrJob,
  GradingTargetError,
  type AppliedDto,
  type GradeAttemptOptions,
  type GradeAttemptResult,
} from "./service"
import type { AiJobDeps } from "@/lib/jobs/ai-job"

/**
 * `POST /api/units/[id]/events` (spec 5.3, 7.3, 8.2): the renderer's events
 * become attempts. The server is authoritative: closed blocks are re-scored here
 * from the validated answer (the client's `score` and `correct` are ignored and
 * only compared, to report tampering); open blocks are stored ungraded and sent to
 * F13; `unit_finished` completes the unit (elements introduced, ratings applied).
 * Every event carries a client id: the attempt's idempotency key is derived from
 * it, so a replay changes nothing (offline sync, double submit).
 */

const MAX_OPEN_ANSWER_CHARS = 10_000
const DAY = 24 * 3_600_000

const clientEventId = z.string().min(8).max(100)
/** Epoch milliseconds (the renderer's `at`) or an ISO timestamp. */
const at = z.union([z.number().int().min(0), z.iso.datetime({ offset: true })])
const variables = z.record(z.string().max(60), z.union([z.number(), z.string().max(200), z.boolean()]))

const blockAnswered = z.object({
  type: z.literal("block_answered"),
  clientEventId,
  blockId: z.string().min(1).max(100),
  answer: z.unknown(),
  attempts: z.number().int().min(1).max(50).default(1),
  timeMs: z.number().min(0).max(DAY).optional(),
  confidence: z.enum(ATTEMPT_CONFIDENCES).optional(),
  at,
  /** Values of slider-bound variables, for `numeric.answer_expr`. */
  variables: variables.optional(),
  /** What the client computed: never trusted, only compared. */
  score: z.number().optional(),
  maxScore: z.number().optional(),
  correct: z.boolean().optional(),
})
const unitFinished = z.object({
  type: z.literal("unit_finished"),
  clientEventId,
  at,
  durationMs: z.number().min(0).max(DAY).optional(),
  startedAt: at.optional(),
  score: z.number().optional(),
  maxScore: z.number().optional(),
})
const unitStarted = z.object({ type: z.literal("unit_started"), clientEventId: clientEventId.optional(), at: at.optional() })

export const unitEventSchema = z.discriminatedUnion("type", [blockAnswered, unitFinished, unitStarted])
export const unitEventsBodySchema = z.object({ events: z.array(unitEventSchema).min(1).max(100) })
export type UnitEvent = z.infer<typeof unitEventSchema>

export type GradingDelivery =
  | { mode: "inline"; result: GradeAttemptResult }
  | { mode: "job"; jobId: string }
  | { mode: "none"; reason: string }

export type EventResult =
  | { type: "unit_started"; status: "ignored" }
  | {
      type: "block_answered"
      status: "recorded"
      clientEventId: string
      blockId: string
      kind: "closed"
      attemptId: string
      replay: boolean
      score: number
      maxScore: number
      correct: boolean
      /** The client reported another score than the server computed (the server's wins). */
      clientScoreDiffers: boolean
    }
  | {
      type: "block_answered"
      status: "recorded"
      clientEventId: string
      blockId: string
      kind: "open"
      attemptId: string
      replay: boolean
      grading: GradingDelivery
    }
  | {
      type: "block_answered" | "unit_finished"
      status: "rejected"
      clientEventId: string
      blockId?: string
      reason: "unknown_block" | "invalid_answer" | "unscorable" | "invalid_time" | "answer_too_long" | "unit_not_found"
    }
  | {
      type: "unit_finished"
      status: "recorded"
      clientEventId: string
      replay: boolean
      introduced: string[]
      applied: AppliedDto[]
    }

export type ProcessEventsOptions = {
  /** Options of the open-answer grading (deadline, test seams). */
  grading?: GradeAttemptOptions & { timeoutMs?: number; jobDeps?: AiJobDeps }
  now?: Date
}

/** The ready unit of this learner, or null (also for another user's unit). */
export async function loadReadyUnit(userId: string, unitId: string) {
  const [row] = await db
    .select()
    .from(unit)
    .where(and(eq(unit.id, unitId), eq(unit.userId, userId), eq(unit.status, "ready")))
  return row?.luf ? { row, doc: row.luf as unknown as LufUnit } : null
}

const key = (event: { clientEventId?: string }) => `unit-event:${event.clientEventId}`
const toMs = (v: number | string) => (typeof v === "number" ? v : Date.parse(v))

export async function processUnitEvents(
  userId: string,
  unitId: string,
  events: UnitEvent[],
  opts: ProcessEventsOptions = {}
): Promise<EventResult[] | null> {
  const loaded = await loadReadyUnit(userId, unitId)
  if (!loaded) return null
  const { doc } = loaded
  const blocks = walkBlocks(doc)
  const results: EventResult[] = []

  for (const event of events) {
    if (event.type === "unit_started") {
      results.push({ type: "unit_started", status: "ignored" })
      continue
    }

    if (event.type === "unit_finished") {
      const finishedAt = new Date(toMs(event.at))
      const startedAt = new Date(
        event.startedAt !== undefined ? toMs(event.startedAt) : finishedAt.getTime() - (event.durationMs ?? 6 * 3_600_000)
      )
      try {
        const r = await completeUnit(
          { userId, unitId, startedAt, finishedAt, idempotencyKey: key(event) },
          { now: opts.now }
        )
        results.push({
          type: "unit_finished",
          status: "recorded",
          clientEventId: event.clientEventId,
          replay: r.replay,
          introduced: r.introduced,
          applied: r.applied.map((a) => ({ knowledgeElementId: a.knowledgeElementId, rating: a.rating, due: a.due.toISOString() })),
        })
      } catch (error) {
        if (error instanceof AttemptTimeError) {
          results.push({ type: "unit_finished", status: "rejected", clientEventId: event.clientEventId, reason: "invalid_time" })
        } else if (error instanceof PracticeNotFoundError) {
          results.push({ type: "unit_finished", status: "rejected", clientEventId: event.clientEventId, reason: "unit_not_found" })
        } else throw error
      }
      continue
    }

    // block_answered
    const reject = (reason: Extract<EventResult, { status: "rejected" }>["reason"]): EventResult => ({
      type: "block_answered",
      status: "rejected",
      clientEventId: event.clientEventId,
      blockId: event.blockId,
      reason,
    })
    const loc = blocks.find((l) => l.block.id === event.blockId && !l.path.includes(".steps["))
    const block = loc?.block
    if (!loc || !block || !(isClosedBlock(block) || isOpenBlock(block))) {
      results.push(reject("unknown_block"))
      continue
    }
    const stepKind = doc.steps[loc.stepIndex]?.kind ?? "practice"
    const scheduled = affectsSchedule(block, stepKind)
    const attemptedAt = new Date(toMs(event.at))
    const base = {
      userId,
      ownerType: "unit" as const,
      ownerId: unitId,
      blockId: block.id,
      attemptNo: event.attempts,
      confidence: event.confidence ?? null,
      durationMs: event.timeMs != null ? Math.round(event.timeMs) : null,
      attemptedAt,
      idempotencyKey: key(event),
      scored: scheduled,
    }

    try {
      if (isClosedBlock(block)) {
        const shape = answerSchemas[block.type].safeParse(event.answer)
        if (!shape.success) {
          results.push(reject("invalid_answer"))
          continue
        }
        let score
        try {
          const vars = resolveVariables(doc.variables, event.variables ?? {}).values
          score = scoreBlock(block, shape.data, { vars })
        } catch {
          results.push(reject("unscorable"))
          continue
        }
        const r = await recordAttempt({ ...base, answer: shape.data, score: score.score, maxScore: score.maxScore }, { now: opts.now })
        results.push({
          type: "block_answered",
          status: "recorded",
          clientEventId: event.clientEventId,
          blockId: block.id,
          kind: "closed",
          attemptId: r.attemptId,
          replay: r.replay,
          score: score.score,
          maxScore: score.maxScore,
          correct: score.correct,
          clientScoreDiffers:
            (event.score !== undefined && Math.abs(event.score - score.score) > 1e-9) ||
            (event.correct !== undefined && event.correct !== score.correct),
        })
        continue
      }

      // Open block: stored ungraded, then F13.
      if (typeof event.answer !== "string") {
        results.push(reject("invalid_answer"))
        continue
      }
      if (event.answer.length > MAX_OPEN_ANSWER_CHARS) {
        results.push(reject("answer_too_long"))
        continue
      }
      const r = await recordAttempt({ ...base, answer: event.answer, score: null, maxScore: null }, { now: opts.now })
      let grading: GradingDelivery
      try {
        const g = await gradeInlineOrJob(userId, r.attemptId, { reuseExisting: true, ...opts.grading })
        grading = g.mode === "inline" ? { mode: "inline", result: g.result } : { mode: "job", jobId: g.jobId }
      } catch (error) {
        if (error instanceof GradingTargetError) grading = { mode: "none", reason: error.code }
        else throw error
      }
      results.push({
        type: "block_answered",
        status: "recorded",
        clientEventId: event.clientEventId,
        blockId: block.id,
        kind: "open",
        attemptId: r.attemptId,
        replay: r.replay,
        grading,
      })
    } catch (error) {
      if (error instanceof AttemptTimeError) results.push(reject("invalid_time"))
      else throw error
    }
  }
  return results
}
