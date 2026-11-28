import "server-only"
import { sql } from "drizzle-orm"
import type { Job, SendOptions } from "pg-boss"

/**
 * pg-boss queue of the per-user 1.x → 2.0 data migration (src/lib/migrate-v2).
 * Register in src/lib/jobs/index.ts: add QUEUE_V2_MIGRATION to ALL_QUEUES and
 *   await boss.work<V2MigrationPayload>(QUEUE_V2_MIGRATION, handleV2MigrationJobs)
 * in registerWorkers. Nothing enqueues it automatically.
 */
export const QUEUE_V2_MIGRATION = "v2-migration"

export type V2MigrationPayload = { userId: string; batchSize?: number }

/**
 * One job per user at a time (singletonKey); a retry after a crash resumes,
 * because every step is idempotent. Long lease: a user with tens of thousands
 * of review logs takes minutes, not hours.
 */
export const V2_MIGRATION_SEND_OPTIONS = (userId: string): SendOptions => ({
  singletonKey: `v2-migration:${userId}`,
  retryLimit: 3,
  retryDelay: 60,
  retryBackoff: true,
  expireInSeconds: 2 * 3600,
})

/** Worker handler: migrates each user of the fetched jobs in turn. */
export async function handleV2MigrationJobs(jobs: Job<V2MigrationPayload>[]): Promise<void> {
  const { runV2Migration } = await import("@/lib/migrate-v2")
  for (const job of jobs) {
    await runV2Migration({ userId: job.data.userId, batchSize: job.data.batchSize })
  }
}

/**
 * Queues the migration of one user and marks it `queued`. Returns the pg-boss
 * job id (null when an identical job is already queued or running).
 */
export async function enqueueV2Migration({ userId, batchSize }: V2MigrationPayload): Promise<string | null> {
  const [{ getBoss }, { db }, { v2Migration }] = await Promise.all([
    import("./index"),
    import("@/db"),
    import("@/db/schema"),
  ])
  await db
    .insert(v2Migration)
    .values({ userId, status: "queued" })
    .onConflictDoUpdate({
      target: v2Migration.userId,
      set: { status: "queued", updatedAt: new Date() },
      // Never downgrade a run in progress to "queued".
      setWhere: sql`${v2Migration.status} <> 'running'`,
    })
  const boss = await getBoss()
  return boss.send(QUEUE_V2_MIGRATION, { userId, batchSize }, V2_MIGRATION_SEND_OPTIONS(userId))
}
