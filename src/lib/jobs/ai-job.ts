import "server-only"
import { and, eq, inArray, lte, or } from "drizzle-orm"
import { db } from "@/db"
import { aiJob } from "@/db/schema"
import type { GatewayError, LlmUsage } from "@/lib/llm/types"
import type { AiFunctionId, AiJobInputRef, AiJobProgress, AiJobUsage } from "@/lib/model"
import type { FunctionContext } from "@/lib/knowledge/types"

/**
 * The generic AI job runner (concept 2.6: "all generation runs as background
 * jobs with progress events; jobs are idempotent and resumable").
 *
 * One `ai_job` row per run, executed by a pg-boss worker on the `ai-job` queue:
 *
 * - `createAiJob` inserts the row (a `dedupe_key` makes a double click join the
 *   running job, and resumes a paused one) and queues the worker job.
 * - A handler (registered by name, stored in `input_ref.params.handler`) does the
 *   work through a `JobContext`: progress (`done`/`total` plus a stage key the UI
 *   translates), usage booking after every model call (the gateway's per-job cap
 *   reads `ai_job.usage`), cancellation checkpoints and a small resume state in
 *   `input_ref.params`. Handlers are idempotent: running again continues where
 *   the data says it stopped.
 * - Terminal states: completed, failed, canceled. A gateway `budget_exceeded`
 *   does not fail the job: it becomes `paused` (stage `paused_budget`, the
 *   message in `error`) and `resumeAiJob` continues it.
 * - A job never stays `running` forever: the runner heartbeats `updated_at`
 *   while it works, pg-boss has its own lease and heartbeat (`AI_JOB_LEASE`), a
 *   retry takes over a job whose heartbeat is stale, and the dead-letter queue
 *   ends a job whose retries are used up (`failStuckAiJob`).
 */

export const AI_JOB_HEARTBEAT_MS = 15_000
/** A `running` job whose row was not touched for this long has no live worker. */
export const AI_JOB_STALE_MS = 60_000

/** Stage keys the UI translates (`progress.stage`). */
export const JOB_STAGES = {
  queued: "queued",
  reindexing: "reindexing",
  waitingForReindex: "waiting_for_reindex",
  detectingProfile: "detecting_profile",
  buildingTopicMap: "building_topic_map",
  extractingElements: "extracting_elements",
  checkingSources: "checking_sources",
  pausedBudget: "paused_budget",
  done: "done",
} as const

export class JobCanceledError extends Error {
  constructor() {
    super("job canceled")
    this.name = "JobCanceledError"
  }
}

/** Thrown (or returned as an outcome) when the gateway reports an exhausted budget. */
export class JobPausedError extends Error {
  constructor(public readonly gatewayError: GatewayError) {
    super(gatewayError.message)
    this.name = "JobPausedError"
  }
}

/** The job is being run by another live worker; pg-boss retries later. */
export class JobBusyError extends Error {
  constructor(jobId: string) {
    super(`ai job ${jobId} is running elsewhere`)
    this.name = "JobBusyError"
  }
}

export type JobOutcome =
  | { status: "completed" }
  | { status: "failed"; error: string }
  /** Not finished and waiting on something (for example a re-indexing job): run again after the delay. */
  | { status: "deferred"; delaySeconds: number }

export type JobRow = typeof aiJob.$inferSelect

export type JobContext = {
  job: JobRow
  userId: string
  moduleId: string | null
  /** The job's `input_ref.params`, kept current by `setParams`. */
  params: Record<string, unknown>
  progress(p: { done: number; total: number; stage: string; label?: string; detail?: Record<string, string | number> }): Promise<void>
  /** Books the tokens of one model call into `ai_job.usage` (and records the model). */
  addUsage(usage: Partial<LlmUsage>, model?: string): Promise<void>
  /** Throws `JobCanceledError` when the job was canceled; call between units of work. */
  checkpoint(): Promise<void>
  /** Merges into `input_ref.params` (resume state, reports). */
  setParams(patch: Record<string, unknown>): Promise<void>
  setPromptVersion(version: string): Promise<void>
  /** Context to pass to functions: ids for the ledger and the usage/cancel hooks. */
  fn: FunctionContext
}

export type JobHandler = (ctx: JobContext) => Promise<JobOutcome>

// ---- Handler registry -------------------------------------------------------------

const handlers = new Map<string, JobHandler>()

export function registerJobHandler(name: string, handler: JobHandler): void {
  handlers.set(name, handler)
}

/** Modules that register handlers on import; loaded lazily by the worker. */
const HANDLER_MODULES: (() => Promise<unknown>)[] = [
  () => import("@/lib/knowledge/job-handlers"),
  () => import("@/lib/grading/job-handlers"),
  () => import("@/lib/items/job-handlers"),
]

async function handlerFor(name: string): Promise<JobHandler | undefined> {
  if (!handlers.has(name)) {
    for (const load of HANDLER_MODULES) await load()
  }
  return handlers.get(name)
}

// ---- Dependencies (test seams) ---------------------------------------------------

export type AiJobDeps = {
  /** Queues the worker job; returns the pg-boss job id. */
  enqueue?: (aiJobId: string, opts?: { startAfterSeconds?: number; unique?: boolean }) => Promise<string | null>
  now?: () => Date
  /** Heartbeat interval; 0 disables the timer (tests). */
  heartbeatMs?: number
  staleMs?: number
}

async function defaultEnqueue(
  aiJobId: string,
  opts?: { startAfterSeconds?: number; unique?: boolean }
): Promise<string | null> {
  const { enqueueAiJob } = await import("@/lib/jobs")
  return enqueueAiJob(aiJobId, opts)
}

// ---- Create / cancel / resume -------------------------------------------------------

export type CreateAiJobInput = {
  userId: string
  moduleId?: string | null
  function: AiFunctionId
  /** Name of the registered handler. */
  handler: string
  inputRef: AiJobInputRef
  /** At most one queued/running job per key; a paused one with the same key is resumed. */
  dedupeKey?: string
}

export type CreatedAiJob = { jobId: string; joined: boolean; resumed: boolean }

export async function createAiJob(input: CreateAiJobInput, deps: AiJobDeps = {}): Promise<CreatedAiJob> {
  const enqueue = deps.enqueue ?? defaultEnqueue
  const inputRef: AiJobInputRef = {
    ...input.inputRef,
    params: { ...input.inputRef.params, handler: input.handler },
  }
  const dedupeKey = input.dedupeKey ?? null
  if (dedupeKey) {
    const [paused] = await db
      .select({ id: aiJob.id })
      .from(aiJob)
      .where(and(eq(aiJob.dedupeKey, dedupeKey), eq(aiJob.status, "paused"), eq(aiJob.userId, input.userId)))
      .limit(1)
    if (paused) {
      await resumeAiJob(input.userId, paused.id, deps)
      return { jobId: paused.id, joined: true, resumed: true }
    }
  }
  const [created] = await db
    .insert(aiJob)
    .values({
      userId: input.userId,
      moduleId: input.moduleId ?? null,
      function: input.function,
      inputRef,
      dedupeKey,
      progress: { done: 0, total: 0, stage: JOB_STAGES.queued },
    })
    .onConflictDoNothing()
    .returning({ id: aiJob.id })
  if (!created) {
    const [active] = await db
      .select({ id: aiJob.id })
      .from(aiJob)
      .where(and(eq(aiJob.dedupeKey, dedupeKey ?? ""), inArray(aiJob.status, ["queued", "running"])))
      .limit(1)
    if (active) return { jobId: active.id, joined: true, resumed: false }
    // The active job finished between the insert and the lookup: start fresh.
    return createAiJob(input, deps)
  }
  try {
    const bossJobId = await enqueue(created.id)
    if (bossJobId) await db.update(aiJob).set({ bossJobId }).where(eq(aiJob.id, created.id))
  } catch (error) {
    await db
      .update(aiJob)
      .set({ status: "failed", finishedAt: new Date(), error: "The job could not be scheduled." })
      .where(eq(aiJob.id, created.id))
    throw error
  }
  return { jobId: created.id, joined: false, resumed: false }
}

/** Cancels a queued, running or paused job; a running handler stops at its next checkpoint. */
export async function cancelAiJob(userId: string, jobId: string): Promise<boolean> {
  const rows = await db
    .update(aiJob)
    .set({ status: "canceled", finishedAt: new Date() })
    .where(
      and(eq(aiJob.id, jobId), eq(aiJob.userId, userId), inArray(aiJob.status, ["queued", "running", "paused"]))
    )
    .returning({ bossJobId: aiJob.bossJobId })
  const row = rows[0]
  if (!row) return false
  if (row.bossJobId) {
    try {
      const { getBoss, QUEUE_AI_JOB } = await import("@/lib/jobs")
      await (await getBoss()).cancel(QUEUE_AI_JOB, row.bossJobId)
    } catch {
      // The handler re-checks the status at every checkpoint anyway.
    }
  }
  return true
}

/** Continues a paused job (after the budget was raised or reset). Returns false if it was not paused. */
export async function resumeAiJob(userId: string, jobId: string, deps: AiJobDeps = {}): Promise<boolean> {
  const rows = await db
    .update(aiJob)
    .set({ status: "queued", error: null, finishedAt: null })
    .where(and(eq(aiJob.id, jobId), eq(aiJob.userId, userId), eq(aiJob.status, "paused")))
    .returning({ id: aiJob.id })
  if (rows.length === 0) return false
  try {
    const bossJobId = await (deps.enqueue ?? defaultEnqueue)(jobId, { unique: true })
    if (bossJobId) await db.update(aiJob).set({ bossJobId }).where(eq(aiJob.id, jobId))
  } catch (error) {
    await db
      .update(aiJob)
      .set({ status: "paused", error: "The job could not be scheduled." })
      .where(eq(aiJob.id, jobId))
    throw error
  }
  return true
}

/**
 * Dead letter of the `ai-job` queue: pg-boss gave up (retries used up or the
 * lease kept expiring). A job another live worker is still heartbeating is left
 * alone (the dead letter can also come from repeated "busy" retries).
 */
export async function failStuckAiJob(jobId: string, deps: AiJobDeps = {}): Promise<boolean> {
  const staleMs = deps.staleMs ?? AI_JOB_STALE_MS
  const cutoff = new Date((deps.now?.() ?? new Date()).getTime() - staleMs)
  const rows = await db
    .update(aiJob)
    .set({
      status: "failed",
      finishedAt: new Date(),
      error:
        "The job stopped unexpectedly after several attempts. Start it again to continue where it stopped.",
    })
    .where(
      and(
        eq(aiJob.id, jobId),
        inArray(aiJob.status, ["queued", "running"]),
        lte(aiJob.updatedAt, cutoff)
      )
    )
    .returning({ id: aiJob.id })
  return rows.length > 0
}

// ---- Worker entry point -------------------------------------------------------------

async function bookUsage(jobId: string, usage: Partial<LlmUsage>, model?: string): Promise<void> {
  const input = usage.inputTokens ?? 0
  const output = usage.outputTokens ?? 0
  const calls = usage.calls ?? 0
  if (input === 0 && output === 0 && calls === 0) return
  await db.transaction(async (tx) => {
    const [row] = await tx
      .select({ usage: aiJob.usage })
      .from(aiJob)
      .where(eq(aiJob.id, jobId))
      .for("update")
    if (!row) return
    const prev: AiJobUsage = row.usage ?? { inputTokens: 0, outputTokens: 0, calls: 0 }
    const next: AiJobUsage = {
      inputTokens: prev.inputTokens + input,
      outputTokens: prev.outputTokens + output,
      calls: prev.calls + calls,
    }
    if (model) {
      const by = { ...(prev.byModel ?? {}) }
      const cur = by[model] ?? { inputTokens: 0, outputTokens: 0 }
      by[model] = { inputTokens: cur.inputTokens + input, outputTokens: cur.outputTokens + output }
      next.byModel = by
    } else if (prev.byModel) next.byModel = prev.byModel
    await tx
      .update(aiJob)
      .set({ usage: next, ...(model ? { model } : {}) })
      .where(eq(aiJob.id, jobId))
  })
}

/**
 * Runs one AI job. Safe to call again after any interruption (a pg-boss retry, a
 * resume): the handler continues from the data and `input_ref.params`.
 */
export async function runAiJob(jobId: string, deps: AiJobDeps = {}): Promise<void> {
  const now = deps.now ?? (() => new Date())
  const staleMs = deps.staleMs ?? AI_JOB_STALE_MS
  const row = await db.query.aiJob.findFirst({ where: eq(aiJob.id, jobId) })
  if (!row || !row.userId) return
  if (row.status !== "queued" && row.status !== "running") return

  // Claim: a queued job, or a running one whose heartbeat is stale. A running job
  // with a fresh heartbeat belongs to another live worker.
  const cutoff = new Date(now().getTime() - staleMs)
  const claimed = await db
    .update(aiJob)
    .set({ status: "running", startedAt: row.startedAt ?? now(), error: null })
    .where(
      and(
        eq(aiJob.id, jobId),
        or(
          eq(aiJob.status, "queued"),
          and(eq(aiJob.status, "running"), lte(aiJob.updatedAt, cutoff))
        )
      )
    )
    .returning()
  const job = claimed[0]
  if (!job) throw new JobBusyError(jobId)

  const handlerName = (job.inputRef.params?.handler as string | undefined) ?? ""
  const handler = await handlerFor(handlerName)
  if (!handler) {
    await finish(jobId, "failed", `No handler "${handlerName}" is registered for this job.`)
    return
  }

  let params: Record<string, unknown> = { ...(job.inputRef.params ?? {}) }
  const userId = job.userId!
  const assertActive = async () => {
    const current = await db.query.aiJob.findFirst({ where: eq(aiJob.id, jobId), columns: { status: true } })
    if (!current || current.status === "canceled") throw new JobCanceledError()
  }
  const touch = () => db.update(aiJob).set({ updatedAt: now() }).where(eq(aiJob.id, jobId))
  const ctx: JobContext = {
    job,
    userId,
    moduleId: job.moduleId,
    get params() {
      return params
    },
    async progress(p) {
      const progress: AiJobProgress = {
        done: p.done,
        total: p.total,
        stage: p.stage,
        ...(p.label ? { label: p.label } : {}),
        ...(p.detail ? { detail: p.detail } : {}),
      }
      await db.update(aiJob).set({ progress }).where(eq(aiJob.id, jobId))
    },
    async addUsage(usage, model) {
      await bookUsage(jobId, { calls: 1, ...usage }, model)
    },
    checkpoint: assertActive,
    async setParams(patch) {
      params = { ...params, ...patch }
      await db
        .update(aiJob)
        .set({ inputRef: { ...job.inputRef, params } })
        .where(eq(aiJob.id, jobId))
    },
    async setPromptVersion(version) {
      await db.update(aiJob).set({ promptVersion: version }).where(eq(aiJob.id, jobId))
    },
    fn: {
      userId,
      moduleId: job.moduleId,
      jobId,
      onUsage: (usage, model) => bookUsage(jobId, usage, model),
      checkpoint: assertActive,
    },
  }

  const heartbeatMs = deps.heartbeatMs ?? AI_JOB_HEARTBEAT_MS
  const timer = heartbeatMs > 0 ? setInterval(() => void touch().catch(() => {}), heartbeatMs) : null
  timer?.unref?.()
  try {
    const outcome = await handler(ctx)
    if (outcome.status === "completed") await finish(jobId, "completed", null)
    else if (outcome.status === "failed") await finish(jobId, "failed", outcome.error)
    else await defer(jobId, outcome.delaySeconds, deps)
  } catch (error) {
    if (error instanceof JobCanceledError) return // already `canceled`
    if (error instanceof JobPausedError) {
      await pause(jobId, error.gatewayError)
      return
    }
    // Unexpected: record it, leave the job `running` and let pg-boss retry (the
    // handler resumes). When the retries are used up the dead letter fails it.
    const message = error instanceof Error ? error.message : String(error)
    console.error("[ai-job] failed", jobId, error)
    await db
      .update(aiJob)
      .set({ error: message.slice(0, 500) })
      .where(and(eq(aiJob.id, jobId), eq(aiJob.status, "running")))
    throw error
  } finally {
    if (timer) clearInterval(timer)
  }
}

async function finish(jobId: string, status: "completed" | "failed", error: string | null): Promise<void> {
  const [row] = await db.select({ progress: aiJob.progress }).from(aiJob).where(eq(aiJob.id, jobId))
  const progress: AiJobProgress | undefined = row?.progress
    ? status === "completed"
      ? { ...row.progress, done: row.progress.total, stage: JOB_STAGES.done }
      : row.progress
    : undefined
  await db
    .update(aiJob)
    .set({ status, error, finishedAt: new Date(), ...(progress ? { progress } : {}) })
    .where(and(eq(aiJob.id, jobId), eq(aiJob.status, "running")))
}

async function pause(jobId: string, gatewayError: GatewayError): Promise<void> {
  const [row] = await db.select({ progress: aiJob.progress }).from(aiJob).where(eq(aiJob.id, jobId))
  await db
    .update(aiJob)
    .set({
      status: "paused",
      error: gatewayError.message.slice(0, 500),
      progress: {
        done: row?.progress?.done ?? 0,
        total: row?.progress?.total ?? 0,
        stage: JOB_STAGES.pausedBudget,
        detail: { scope: gatewayError.scope ?? "monthly" },
      },
    })
    .where(and(eq(aiJob.id, jobId), eq(aiJob.status, "running")))
}

async function defer(jobId: string, delaySeconds: number, deps: AiJobDeps): Promise<void> {
  const moved = await db
    .update(aiJob)
    .set({ status: "queued" })
    .where(and(eq(aiJob.id, jobId), eq(aiJob.status, "running")))
    .returning({ id: aiJob.id })
  if (moved.length === 0) return
  const bossJobId = await (deps.enqueue ?? defaultEnqueue)(jobId, { startAfterSeconds: delaySeconds, unique: true })
  if (bossJobId) await db.update(aiJob).set({ bossJobId }).where(eq(aiJob.id, jobId))
}

// ---- Reads --------------------------------------------------------------------------

/** One job of this user, or null (also for another user's job). */
export async function getAiJob(userId: string, jobId: string): Promise<JobRow | null> {
  const row = await db.query.aiJob.findFirst({
    where: and(eq(aiJob.id, jobId), eq(aiJob.userId, userId)),
  })
  return row ?? null
}
