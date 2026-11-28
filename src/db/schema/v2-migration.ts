import { integer, jsonb, pgTable, text, timestamp } from "drizzle-orm/pg-core"
import { user } from "./auth"

export type V2MigrationStatus = "queued" | "running" | "completed" | "failed" | "mismatch"

/** Per-step counters of a 1.x → 2.0 data migration run. */
export type V2MigrationStepCounts = {
  /** Legacy rows the step looked at in this run. */
  seen: number
  /** 2.0 rows the step created (or, for `exams`/`reconcile`, updated). */
  created: number
  /** Rows that already existed (ON CONFLICT DO NOTHING) — a re-run. */
  existing: number
  batches: number
}

export type V2MigrationProgress = {
  step: string
  steps: Record<string, V2MigrationStepCounts>
  /** Final verification (totals per legacy table vs. migrated rows). */
  summary?: Record<string, { legacy: number; migrated: number }>
  /** Set when a batch verification failed: what did not match. */
  mismatch?: { step: string; detail: string }
}

/**
 * Progress of the 1.x → 2.0 data migration, one row per user
 * (src/lib/migrate-v2). The job itself is resumable without this row — every
 * step is idempotent through `legacy_ref` / `attempt.idempotency_key` — so the
 * row only reports status, counts and the last error. It is not an `ai_job`
 * because the migration is not an AI function (ai_job.function is F01..F20).
 */
export const v2Migration = pgTable("v2_migration", {
  userId: text("user_id")
    .primaryKey()
    .references(() => user.id, { onDelete: "cascade" }),
  status: text("status").$type<V2MigrationStatus>().notNull().default("queued"),
  progress: jsonb("progress").$type<V2MigrationProgress>().notNull().default({ step: "queued", steps: {} }),
  error: text("error"),
  runs: integer("runs").notNull().default(0),
  startedAt: timestamp("started_at", { withTimezone: true }),
  finishedAt: timestamp("finished_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
})
