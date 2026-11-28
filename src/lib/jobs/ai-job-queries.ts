import "server-only"
import { and, desc, eq, gt, inArray, or } from "drizzle-orm"
import { db } from "@/db"
import { aiJob } from "@/db/schema"
import { toJobDto, type JobDto } from "./ai-job-dto"

/** How long a finished job stays in the stream, so a page that just loaded sees how it ended. */
const RECENT_MS = 10 * 60_000
const STREAM_LIMIT = 50

/** One job of this user as the API shows it, or null (also for somebody else's job). */
export async function getJobDto(userId: string, jobId: string): Promise<JobDto | null> {
  const row = await db.query.aiJob.findFirst({
    where: and(eq(aiJob.id, jobId), eq(aiJob.userId, userId)),
  })
  return row ? toJobDto(row) : null
}

/**
 * The user's active jobs and those that changed in the last minutes, optionally
 * for one course or one job. Always filtered by `user_id`: the stream can never
 * show another learner's job.
 */
export async function listStreamJobs(
  userId: string,
  filter: { moduleId?: string | null; jobId?: string | null } = {},
  now: Date = new Date()
): Promise<JobDto[]> {
  const rows = await db
    .select()
    .from(aiJob)
    .where(
      and(
        eq(aiJob.userId, userId),
        filter.moduleId ? eq(aiJob.moduleId, filter.moduleId) : undefined,
        filter.jobId ? eq(aiJob.id, filter.jobId) : undefined,
        or(
          inArray(aiJob.status, ["queued", "running", "paused"]),
          gt(aiJob.updatedAt, new Date(now.getTime() - RECENT_MS))
        )
      )
    )
    .orderBy(desc(aiJob.updatedAt))
    .limit(STREAM_LIMIT)
  return rows.map(toJobDto)
}
