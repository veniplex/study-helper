import { index, jsonb, pgTable, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core"
import { relations, sql } from "drizzle-orm"
import type {
  AiFunctionId,
  AiJobInputRef,
  AiJobProgress,
  AiJobStatus,
  AiJobUsage,
} from "@/lib/model"
import { user } from "./auth"
import { studyModule } from "./studies"

/**
 * Queue view and audit of one AI function run (F01..F20, section 2.6). The
 * pg-boss job does the work; this row is what the UI streams (progress,
 * label) and what budgets and evaluation read (usage, prompt version). The
 * 1.x `generation_job` / `generation_coverage` stay alongside until the
 * generation package replaces them.
 */
export const aiJob = pgTable(
  "ai_job",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    /** Null for instance-wide jobs started by the system or an admin. */
    userId: text("user_id").references(() => user.id, { onDelete: "cascade" }),
    moduleId: text("module_id").references(() => studyModule.id, { onDelete: "cascade" }),
    function: text("function").$type<AiFunctionId>().notNull(),
    inputRef: jsonb("input_ref").$type<AiJobInputRef>().notNull(),
    status: text("status").$type<AiJobStatus>().notNull().default("queued"),
    progress: jsonb("progress").$type<AiJobProgress>(),
    error: text("error"),
    usage: jsonb("usage").$type<AiJobUsage>(),
    promptVersion: text("prompt_version"),
    /** "providerId:modelId" the job ran with. */
    model: text("model"),
    /** pg-boss job id (uuid) of the worker job that executes this run. */
    bossJobId: text("boss_job_id"),
    /**
     * Idempotency key (e.g. "F03:topic:<id>"): at most one queued/running job
     * per key, so double clicks and retries join the running job.
     */
    dedupeKey: text("dedupe_key"),
    startedAt: timestamp("started_at", { withTimezone: true }),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [
    index("ai_job_status_idx").on(t.status, t.createdAt),
    index("ai_job_user_created_idx").on(t.userId, t.createdAt),
    index("ai_job_module_idx").on(t.moduleId),
    index("ai_job_boss_idx").on(t.bossJobId),
    uniqueIndex("ai_job_dedupe_active_uq")
      .on(t.dedupeKey)
      .where(sql`${t.dedupeKey} IS NOT NULL AND ${t.status} IN ('queued', 'running')`),
  ]
)

export const aiJobRelations = relations(aiJob, ({ one }) => ({
  module: one(studyModule, { fields: [aiJob.moduleId], references: [studyModule.id] }),
}))
