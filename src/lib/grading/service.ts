import "server-only"
import { and, desc, eq, gte, isNull } from "drizzle-orm"
import { db } from "@/db"
import { attempt, grading, item, itemElement, unit } from "@/db/schema"
import type { FunctionContext } from "@/lib/knowledge/types"
import { createAiJob, type AiJobDeps } from "@/lib/jobs/ai-job"
import {
  gradeOpenAnswer,
  SELF_GRADE_CONFIDENCE,
  type GradeContext,
  type GradeOpenAnswerInput,
  type GradeOutcome,
  type StoredGrading,
} from "@/lib/llm/functions/grade-open-answer"
import { affectsSchedule, isOpenBlock, walkBlocks, type LufUnit, type OpenBlock } from "@/lib/luf"
import type { Grader, GradingResult, QuestionPayload } from "@/lib/model"
import { PracticeNotFoundError } from "@/lib/practice/attempts"
import { applyGrading, type OpenAnswerGrader, type OpenAnswerGradingSubmission } from "@/lib/practice/grading"
import { loadChunksByIds, loadProfile, sourceRefChunkIds, topicGradingChunks } from "./context"
import { toGradeResultDto, type GradeResultDto } from "./dto"
import type { GradingChunk, RubricView, SelfGradeReason } from "./types"

/**
 * Grading of stored open attempts (F13 wiring, spec 7.3 and 8.2):
 * load the block of an attempt (owner-scoped), grade it, store the grading
 * with `applyGrading` (which completes the attempt exactly once and rates the
 * element), decide between "inline" and "job" delivery.
 *
 * Inline vs job: the model call runs in the request with a deadline of
 * `INLINE_GRADING_TIMEOUT_MS` (8 s, env `GRADING_INLINE_MS`). A tier-L grading of
 * a short answer takes about 3-10 s; the renderer already shows a Skeleton, so a
 * short wait is fine, but a request must not hang behind a slow or queued model.
 * When the deadline passes the call is aborted before anything is stored and
 * the same grading is queued as an `ai_job` (handler `grade-attempt`, dedupe key
 * `F13:attempt:<id>`); the client then follows the job on `/api/jobs/stream` and reads the
 * result from `GET /api/attempts/<id>/grade`.
 */

export const INLINE_GRADING_TIMEOUT_MS = Number(process.env.GRADING_INLINE_MS ?? 8_000)

export class GradingTargetError extends Error {
  constructor(public readonly code: "not_found" | "not_open_block" | "no_answer", message?: string) {
    super(message ?? code)
    this.name = "GradingTargetError"
  }
}

/** Thrown by an `OpenAnswerGrader` when no AI score can be produced: the learner grades against the rubric. */
export class SelfGradeRequiredError extends Error {
  constructor(
    public readonly reason: SelfGradeReason,
    public readonly rubric: RubricView[],
    public readonly maxScore: number
  ) {
    super(`self-grade required: ${reason}`)
    this.name = "SelfGradeRequiredError"
  }
}

export type GradingTarget = {
  attemptId: string
  moduleId: string | null
  ownerType: "unit" | "item"
  ownerId: string
  blockId: string
  block: OpenBlock
  /** Whether the grading may touch the schedule (scored block, not an `explore` step). */
  affectsSchedule: boolean
  gradedAt: Date | null
  attemptedAt: Date
  input: GradeOpenAnswerInput
}

/** The text of an open answer as stored on an attempt. */
export function answerText(answer: unknown): string | null {
  if (typeof answer === "string") return answer
  const t = answer && typeof answer === "object" ? (answer as { text?: unknown }).text : undefined
  return typeof t === "string" ? t : null
}

type Sources = { chunk_id: string }[] | undefined

/** Loads the block, rubric, cited chunks and course profile of an open attempt. Throws `GradingTargetError`. */
export async function loadGradingTarget(userId: string, attemptId: string): Promise<GradingTarget> {
  const [a] = await db
    .select()
    .from(attempt)
    .where(and(eq(attempt.id, attemptId), eq(attempt.userId, userId)))
  if (!a) throw new GradingTargetError("not_found")

  let block: unknown
  let stepKind: string | null = null
  let moduleId: string | null = a.moduleId
  let topicId: string | null = null
  const cited: string[] = []
  const collect = (s: Sources) => {
    for (const x of s ?? []) cited.push(x.chunk_id)
  }
  if (a.ownerType === "unit") {
    const [u] = await db.select().from(unit).where(and(eq(unit.id, a.ownerId), eq(unit.userId, userId)))
    if (!u?.luf) throw new GradingTargetError("not_found")
    const doc = u.luf as unknown as LufUnit
    const found = walkBlocks(doc).find((l) => l.block.id === a.blockId)
    if (!found) throw new GradingTargetError("not_found")
    block = found.block
    stepKind = doc.steps[found.stepIndex]?.kind ?? null
    moduleId = moduleId ?? u.moduleId
    topicId = u.topicId
    collect((found.block as { sources?: Sources }).sources)
    collect((doc as { sources?: Sources }).sources)
  } else if (a.ownerType === "item") {
    const [row] = await db.select().from(item).where(and(eq(item.id, a.ownerId), eq(item.userId, userId)))
    if (!row || row.kind !== "question") throw new GradingTargetError("not_found")
    block = (row.payload as QuestionPayload).block
    moduleId = moduleId ?? row.moduleId
  } else {
    throw new GradingTargetError("not_open_block")
  }
  if (!block || typeof block !== "object" || !isOpenBlock(block as { type: string })) {
    throw new GradingTargetError("not_open_block")
  }
  const open = block as OpenBlock
  collect((open as { sources?: Sources }).sources)
  for (const r of open.rubric) collect(r.sources)

  const text = answerText(a.answer)
  if (text === null) throw new GradingTargetError("no_answer")

  let chunks: GradingChunk[] = await loadChunksByIds(userId, cited)
  if (chunks.length === 0) {
    // The block cites nothing loadable: fall back to the owner's source refs, its elements' refs, then the topic.
    const owners: { ownerType: "item" | "unit" | "knowledge_element"; ownerId: string }[] = [
      { ownerType: a.ownerType as "item" | "unit", ownerId: a.ownerId },
    ]
    const links = await db
      .select({ ke: itemElement.knowledgeElementId })
      .from(itemElement)
      .where(a.ownerType === "item" ? eq(itemElement.itemId, a.ownerId) : eq(itemElement.unitId, a.ownerId))
    for (const l of links) owners.push({ ownerType: "knowledge_element", ownerId: l.ke })
    chunks = (await loadChunksByIds(userId, await sourceRefChunkIds(userId, owners))).slice(0, 6)
    if (chunks.length === 0) chunks = await topicGradingChunks(userId, topicId, 6)
  }

  const profile = await loadProfile(moduleId)
  const o = open as OpenBlock & { language?: string; tests?: { input: string; expected: string }[] }
  return {
    attemptId,
    moduleId,
    ownerType: a.ownerType,
    ownerId: a.ownerId,
    blockId: a.blockId ?? open.id,
    block: open,
    affectsSchedule: affectsSchedule(open, stepKind ?? "practice"),
    gradedAt: a.gradedAt,
    attemptedAt: a.attemptedAt,
    input: {
      blockId: a.blockId ?? open.id,
      blockType: open.type,
      prompt: open.prompt,
      rubric: open.rubric.map((r) => ({ id: r.id, text: r.text, points: r.points, ...(r.sources ? { sources: r.sources } : {}) })),
      answer: text,
      chunks,
      profile,
      ...(open.type === "code_answer" ? { code: { language: o.language ?? "", ...(o.tests ? { tests: o.tests } : {}) } } : {}),
    },
  }
}

// ---- Cache and stored gradings ---------------------------------------------------------

/** An earlier, undisputed AI grading of the same rubric and answer for this learner (7.3: same answer, same score). */
export async function lookupCachedGrading(userId: string, key: string): Promise<StoredGrading | null> {
  const [row] = await db
    .select({ result: grading.result, grader: grading.grader, model: grading.model, promptVersion: grading.promptVersion })
    .from(grading)
    .innerJoin(attempt, eq(attempt.id, grading.attemptId))
    .where(and(eq(grading.cacheKey, key), eq(attempt.userId, userId), eq(grading.grader, "ai"), eq(grading.disputed, false)))
    .orderBy(desc(grading.createdAt))
    .limit(1)
  return row ?? null
}

export type StoredGradingRow = {
  id: string
  grader: Grader
  result: GradingResult
  confidence: number | null
  disputed: boolean
  createdAt: Date
}

/** The newest grading of an attempt of this user. */
export async function latestGrading(userId: string, attemptId: string): Promise<StoredGradingRow | null> {
  const [row] = await db
    .select({
      id: grading.id,
      grader: grading.grader,
      result: grading.result,
      confidence: grading.confidence,
      disputed: grading.disputed,
      createdAt: grading.createdAt,
    })
    .from(grading)
    .innerJoin(attempt, eq(attempt.id, grading.attemptId))
    .where(and(eq(grading.attemptId, attemptId), eq(attempt.userId, userId)))
    .orderBy(desc(grading.createdAt), desc(grading.id))
    .limit(1)
  return row ?? null
}

// ---- Grading one attempt ---------------------------------------------------------------

export type AppliedDto = { knowledgeElementId: string; rating: number; due: string }

export type GradeAttemptResult =
  | {
      status: "graded"
      gradingId: string
      grader: "ai" | "rule" | "self"
      /** The attempt got its final score from this grading. */
      completed: boolean
      applied: AppliedDto[]
      result: GradeResultDto
      cached: boolean
      /** Graded in code without a model (empty, too short, copy of the question). */
      trivial?: string
      disputed?: boolean
    }
  | {
      status: "self_grade"
      reason: SelfGradeReason
      rubric: RubricView[]
      maxScore: number
      /** Stored low-confidence AI grading (never final), when there is one. */
      gradingId: string | null
      reference: GradeResultDto | null
    }

export type GradeAttemptOptions = {
  force?: boolean
  /** Return the attempt's newest AI grading instead of grading again (event replays). */
  reuseExisting?: boolean
  signal?: AbortSignal
  /** Job context: ids for the ledger and the usage/cancel hooks. */
  fn?: FunctionContext
  /** Test seam: replaces the model call. */
  grader?: (input: GradeOpenAnswerInput, ctx: GradeContext) => Promise<GradeOutcome>
  checker?: GradeContext["checker"]
  now?: Date
}

async function gradeTarget(userId: string, target: GradingTarget, answer: string, opts: GradeAttemptOptions): Promise<GradeOutcome> {
  const run = opts.grader ?? gradeOpenAnswer
  return run(
    { ...target.input, answer },
    {
      userId,
      moduleId: target.moduleId,
      jobId: opts.fn?.jobId,
      onUsage: opts.fn?.onUsage,
      force: opts.force,
      signal: opts.signal,
      checker: opts.checker,
      lookupCache: (key) => lookupCachedGrading(userId, key),
    }
  )
}

/** A unit block's attempt whose unit run has not been finished yet (`completeUnit` writes a unit-level attempt). */
async function unitRunOpen(userId: string, target: GradingTarget): Promise<boolean> {
  if (target.ownerType !== "unit") return false
  const [done] = await db
    .select({ id: attempt.id })
    .from(attempt)
    .where(
      and(
        eq(attempt.userId, userId),
        eq(attempt.ownerType, "unit"),
        eq(attempt.ownerId, target.ownerId),
        isNull(attempt.blockId),
        gte(attempt.attemptedAt, target.attemptedAt)
      )
    )
    .limit(1)
  return !done
}

/**
 * Stores a grading. `applyGrading` completes the attempt AND rates the elements
 * at once. That is right for question items, and for a unit block whose unit has
 * already been finished (the late grading of a job). Two cases must not rate here:
 * - a unit block graded while its unit run is still open: `completeUnit` rates
 *   every element once when the unit is finished, from the stored scores (like
 *   closed blocks, 7.4); rating here as well would count the block twice;
 * - an unscored open block (`self_explain` by default, `explore` steps): 7.4 says
 *   it never affects the schedule.
 * In both the grading row is written here and the attempt is completed without a
 * rating (the same single allowed update `applyGrading` makes).
 */
async function storeGrading(userId: string, target: GradingTarget, submission: OpenAnswerGradingSubmission, now?: Date) {
  if (target.affectsSchedule && !(await unitRunOpen(userId, target))) {
    return applyGrading(userId, target.attemptId, submission, { now })
  }
  const { result } = submission
  const at = now ?? new Date()
  return db.transaction(async (tx) => {
    const [a] = await tx
      .select({ gradedAt: attempt.gradedAt })
      .from(attempt)
      .where(and(eq(attempt.id, target.attemptId), eq(attempt.userId, userId)))
      .for("update")
    if (!a) throw new PracticeNotFoundError("attempt")
    const [g] = await tx
      .insert(grading)
      .values({
        attemptId: target.attemptId,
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
    const done = await tx
      .update(attempt)
      .set({ score: result.score, maxScore: result.maxScore, rating: null, gradedAt: at })
      .where(and(eq(attempt.id, target.attemptId), isNull(attempt.gradedAt)))
      .returning({ id: attempt.id })
    return { gradingId: g!.id, completed: done.length === 1, awaitingSelfGrade: false, applied: [] }
  })
}

const dueIso = (applied: { knowledgeElementId: string; rating: number; due: Date }[]): AppliedDto[] =>
  applied.map((x) => ({ knowledgeElementId: x.knowledgeElementId, rating: x.rating, due: x.due.toISOString() }))

/**
 * Grades one stored open attempt and stores the outcome. Returns the typed
 * result: a stored grading, or the rubric for self-grading. Throws
 * `GradingTargetError` (unknown or foreign attempt, not an open block) and the
 * signal's abort error when the caller's deadline passed (nothing stored).
 */
export async function gradeAttempt(userId: string, attemptId: string, opts: GradeAttemptOptions = {}): Promise<GradeAttemptResult> {
  const target = await loadGradingTarget(userId, attemptId)
  if (opts.reuseExisting && !opts.force) {
    const existing = await latestGrading(userId, attemptId)
    if (existing && existing.grader !== "self") {
      const awaiting = existing.grader === "ai" && existing.result.confidence < SELF_GRADE_CONFIDENCE
      const dto = toGradeResultDto(existing.result, target.blockId)
      if (awaiting) {
        return { status: "self_grade", reason: "low_confidence", rubric: rubricOf(target), maxScore: existing.result.maxScore, gradingId: existing.id, reference: dto }
      }
      return { status: "graded", gradingId: existing.id, grader: existing.grader, completed: target.gradedAt != null, applied: [], result: dto, cached: true, disputed: existing.disputed }
    }
  }
  const answer = target.input.answer
  const outcome = await gradeTarget(userId, target, answer, opts)
  opts.signal?.throwIfAborted()

  if (outcome.kind === "graded") {
    const stored = await storeGrading(
      userId,
      target,
      { result: outcome.result, grader: outcome.grader, model: outcome.model, promptVersion: outcome.promptVersion, cacheKey: outcome.cacheKey },
      opts.now
    )
    return {
      status: "graded",
      gradingId: stored.gradingId,
      grader: outcome.grader,
      completed: stored.completed,
      applied: dueIso(stored.applied),
      result: toGradeResultDto(outcome.result, target.blockId),
      cached: outcome.cached,
      ...(outcome.trivial ? { trivial: outcome.trivial } : {}),
    }
  }

  // Self-grade. A low-confidence AI grading is kept as a reference (stored, never final); the rest is not stored.
  let gradingId: string | null = null
  const ref = outcome.reference
  if (ref && ref.result.confidence < SELF_GRADE_CONFIDENCE) {
    const stored = await storeGrading(
      userId,
      target,
      { result: ref.result, grader: "ai", model: ref.model, promptVersion: ref.promptVersion, cacheKey: ref.cacheKey },
      opts.now
    )
    gradingId = stored.gradingId
  }
  return {
    status: "self_grade",
    reason: outcome.reason,
    rubric: outcome.rubric,
    maxScore: outcome.maxScore,
    gradingId,
    reference: ref ? toGradeResultDto(ref.result, target.blockId) : null,
  }
}

const rubricOf = (t: GradingTarget): RubricView[] => t.input.rubric.map((c) => ({ id: c.id, text: c.text, points: c.points }))

/**
 * The `OpenAnswerGrader` of `src/lib/practice` for one learner: returns the
 * submission for `applyGrading` (a low-confidence grading comes back too:
 * `applyGrading` stores it and waits for the self-grade) and throws
 * `SelfGradeRequiredError` when there is no AI grading to store.
 */
export function createOpenAnswerGrader(userId: string, opts: GradeAttemptOptions = {}): OpenAnswerGrader {
  return async ({ attemptId, answer }) => {
    const target = await loadGradingTarget(userId, attemptId)
    const text = answerText(answer) ?? target.input.answer
    const outcome = await gradeTarget(userId, target, text, opts)
    if (outcome.kind === "graded") {
      return { result: outcome.result, grader: outcome.grader, model: outcome.model, promptVersion: outcome.promptVersion, cacheKey: outcome.cacheKey }
    }
    const ref = outcome.reference
    if (ref && ref.result.confidence < SELF_GRADE_CONFIDENCE) {
      return { result: ref.result, grader: "ai", model: ref.model, promptVersion: ref.promptVersion, cacheKey: ref.cacheKey }
    }
    throw new SelfGradeRequiredError(outcome.reason, outcome.rubric, outcome.maxScore)
  }
}

/** The grading state of an attempt for `GET /api/attempts/[id]/grade` (the client reads the result of a job here). */
export async function getAttemptGrading(userId: string, attemptId: string) {
  const [a] = await db
    .select({ id: attempt.id, blockId: attempt.blockId, score: attempt.score, maxScore: attempt.maxScore, gradedAt: attempt.gradedAt })
    .from(attempt)
    .where(and(eq(attempt.id, attemptId), eq(attempt.userId, userId)))
  if (!a) return null
  const g = await latestGrading(userId, attemptId)
  return {
    attemptId: a.id,
    completed: a.gradedAt != null,
    score: a.score,
    maxScore: a.maxScore,
    grading: g
      ? {
          id: g.id,
          grader: g.grader,
          disputed: g.disputed,
          awaitingSelfGrade: g.grader === "ai" && g.result.confidence < SELF_GRADE_CONFIDENCE && a.gradedAt == null,
          result: toGradeResultDto(g.result, a.blockId),
        }
      : null,
  }
}

// ---- Inline or job -----------------------------------------------------------------------

export type InlineOrJob =
  | { mode: "inline"; result: GradeAttemptResult }
  | { mode: "job"; jobId: string; joined: boolean }

const isAbort = (e: unknown) => e instanceof Error && (e.name === "AbortError" || e.name === "TimeoutError")

export async function gradeInlineOrJob(
  userId: string,
  attemptId: string,
  opts: GradeAttemptOptions & { timeoutMs?: number; jobDeps?: AiJobDeps } = {}
): Promise<InlineOrJob> {
  const timeoutMs = opts.timeoutMs ?? INLINE_GRADING_TIMEOUT_MS
  const target = await loadGradingTarget(userId, attemptId) // 404 / not-open-block surface before a job is queued
  const queue = async (): Promise<InlineOrJob> => {
    const job = await createAiJob(
      {
        userId,
        moduleId: target.moduleId,
        function: "F13",
        handler: "grade-attempt",
        inputRef: { kind: "attempt", ids: [attemptId], params: { force: opts.force === true } },
        dedupeKey: `F13:attempt:${attemptId}`,
      },
      opts.jobDeps
    )
    return { mode: "job", jobId: job.jobId, joined: job.joined }
  }
  if (timeoutMs <= 0) return queue()
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    return { mode: "inline", result: await gradeAttempt(userId, attemptId, { ...opts, signal: controller.signal }) }
  } catch (error) {
    if (controller.signal.aborted && isAbort(error)) return queue()
    throw error
  } finally {
    clearTimeout(timer)
  }
}
