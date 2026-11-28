/**
 * Orchestrates the per-user 1.x → 2.0 data migration (steps.ts) and records
 * progress in `v2_migration`. Resumable and idempotent: run it again at any
 * time — after a crash, a kill mid-batch, or to pick up rows 1.x screens
 * created since the last run — and it continues where the data says it is.
 * Never deletes and never changes 1.x rows (except filling module_goal.format).
 */
import { eq, sql } from "drizzle-orm"
import { db as appDb } from "@/db"
import {
  v2Migration,
  type V2MigrationProgress,
  type V2MigrationStatus,
  type V2MigrationStepCounts,
} from "@/db/schema"
import type { Tx } from "@/lib/practice/db"
import {
  MigrationMismatchError,
  migrateAnswerBatch,
  migrateCardBatch,
  migrateExams,
  migrateQuestionBatch,
  migrateReviewBatch,
  plannedCounts,
  reconcile,
  verifyTotals,
  type BatchResult,
  type StepContext,
} from "./steps"

export const V2_MIGRATION_STEPS = ["cards", "questions", "reviews", "answers", "exams", "reconcile", "verify"] as const
export const DEFAULT_BATCH_SIZE = 500

export type RunV2MigrationOptions = {
  userId: string
  dryRun?: boolean
  batchSize?: number
  db?: typeof appDb
  /** Test hook, runs inside each batch transaction before COMMIT. */
  beforeCommit?: (step: string, batchNo: number, tx: Tx) => Promise<void> | void
}

export type V2MigrationReport =
  | { dryRun: true; userId: string; wouldCreate: Record<string, number> }
  | {
      dryRun: false
      userId: string
      status: V2MigrationStatus
      progress: V2MigrationProgress
    }

const emptyCounts = (): V2MigrationStepCounts => ({ seen: 0, created: 0, existing: 0, batches: 0 })

async function saveProgress(
  database: typeof appDb,
  userId: string,
  patch: Partial<typeof v2Migration.$inferInsert>
) {
  await database
    .insert(v2Migration)
    .values({ userId, ...patch })
    .onConflictDoUpdate({ target: v2Migration.userId, set: { ...patch, updatedAt: new Date() } })
}

export async function runV2Migration(opts: RunV2MigrationOptions): Promise<V2MigrationReport> {
  const database = opts.db ?? appDb
  const { userId } = opts
  if (opts.dryRun) return { dryRun: true, userId, wouldCreate: await plannedCounts(database, userId) }

  const ctx: StepContext = {
    db: database,
    userId,
    batchSize: Math.max(1, Math.min(5000, opts.batchSize ?? DEFAULT_BATCH_SIZE)),
    beforeCommit: opts.beforeCommit,
  }
  const progress: V2MigrationProgress = { step: "cards", steps: {} }
  const startedAt = new Date()
  await database
    .insert(v2Migration)
    .values({ userId, status: "running", progress, error: null, startedAt, finishedAt: null, runs: 1 })
    .onConflictDoUpdate({
      target: v2Migration.userId,
      set: {
        status: "running",
        progress,
        error: null,
        startedAt,
        finishedAt: null,
        runs: sql`${v2Migration.runs} + 1`,
        updatedAt: startedAt,
      },
    })

  const batched = async (step: string, fn: (ctx: StepContext, batchNo: number) => Promise<BatchResult>) => {
    progress.step = step
    const counts = (progress.steps[step] ??= emptyCounts())
    for (;;) {
      const r = await fn(ctx, counts.batches + 1)
      if (r.seen === 0) break
      counts.batches++
      counts.seen += r.seen
      counts.created += r.created
      counts.existing += r.existing
      await saveProgress(database, userId, { progress })
      if (r.seen < ctx.batchSize) break
    }
  }
  const single = async (step: string, fn: (ctx: StepContext) => Promise<BatchResult>) => {
    progress.step = step
    const r = await fn(ctx)
    progress.steps[step] = { ...r, batches: 1 }
    await saveProgress(database, userId, { progress })
  }

  try {
    let verified: Awaited<ReturnType<typeof verifyTotals>> | null = null
    // A second pass picks up rows 1.x screens created while the first ran.
    for (let pass = 0; pass < 2; pass++) {
      const before = JSON.stringify(progress.steps)
      await batched("cards", migrateCardBatch)
      await batched("questions", migrateQuestionBatch)
      await batched("reviews", migrateReviewBatch)
      await batched("answers", migrateAnswerBatch)
      if (pass === 0) {
        await single("exams", migrateExams)
        await single("reconcile", reconcile)
      }
      progress.step = "verify"
      verified = await verifyTotals(database, userId)
      const complete = Object.values(verified.totals).every((t) => t.legacy === t.migrated)
      if (complete || JSON.stringify(progress.steps) === before) break
    }
    const { totals, fsrsMismatches } = verified!
    progress.summary = totals
    const incomplete = Object.entries(totals).filter(([, t]) => t.legacy !== t.migrated)
    if (fsrsMismatches > 0 || incomplete.length > 0) {
      // Rows created by 1.x screens during the run are picked up by the next
      // run; a FSRS difference is a real mismatch.
      if (fsrsMismatches > 0) {
        throw new MigrationMismatchError("verify", `${fsrsMismatches} migrated cards differ from their memory_state`)
      }
      progress.mismatch = {
        step: "verify",
        detail: `not complete yet: ${incomplete.map(([k, t]) => `${k} ${t.migrated}/${t.legacy}`).join(", ")}`,
      }
    }
    const status: V2MigrationStatus = incomplete.length > 0 ? "failed" : "completed"
    await saveProgress(database, userId, {
      status,
      progress,
      finishedAt: new Date(),
      error: incomplete.length > 0 ? progress.mismatch!.detail : null,
    })
    return { dryRun: false, userId, status, progress }
  } catch (error) {
    const mismatch = error instanceof MigrationMismatchError
    if (mismatch) progress.mismatch = { step: error.step, detail: error.detail }
    await saveProgress(database, userId, {
      status: mismatch ? "mismatch" : "failed",
      progress,
      error: error instanceof Error ? error.message : String(error),
      finishedAt: new Date(),
    })
    throw error
  }
}

export type V2MigrationStatusReport = {
  userId: string
  status: V2MigrationStatus | "not_started"
  progress: V2MigrationProgress | null
  error: string | null
  runs: number
  startedAt: Date | null
  finishedAt: Date | null
  /** Live: what is still unmigrated right now (cheap counts). */
  pending: Record<string, number>
}

export async function getV2MigrationStatus(
  userId: string,
  opts: { db?: typeof appDb } = {}
): Promise<V2MigrationStatusReport> {
  const database = opts.db ?? appDb
  const [row] = await database.select().from(v2Migration).where(eq(v2Migration.userId, userId))
  return {
    userId,
    status: row?.status ?? "not_started",
    progress: row?.progress ?? null,
    error: row?.error ?? null,
    runs: row?.runs ?? 0,
    startedAt: row?.startedAt ?? null,
    finishedAt: row?.finishedAt ?? null,
    pending: await plannedCounts(database, userId),
  }
}
