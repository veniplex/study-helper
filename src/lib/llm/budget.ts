import "server-only"
import { dailyUsage, jobUsage, monthlyUsage } from "@/lib/ai/usage"
import type { GatewayError } from "./types"

/**
 * Gateway budgets (spec 8.3 "Budgets"): monthly per-user cap (fails closed, see
 * `getMonthlyLimit`), optional per-user daily budget and optional per-job cap.
 * Exceeding any returns `budget_exceeded`, so a job queue can pause generation
 * while reviews, planning and deterministic grading keep working (they never
 * call the gateway).
 */

/** In-process token tally per job, so a cap holds even before `ai_job.usage` is flushed. */
const jobTally = new Map<string, number>()
const MAX_TRACKED_JOBS = 1000

export function noteJobUsage(jobId: string | null | undefined, tokens: number): void {
  if (!jobId || tokens <= 0) return
  const total = (jobTally.get(jobId) ?? 0) + tokens
  jobTally.delete(jobId)
  jobTally.set(jobId, total)
  while (jobTally.size > MAX_TRACKED_JOBS) {
    const oldest = jobTally.keys().next().value
    if (oldest === undefined) break
    jobTally.delete(oldest)
  }
}

/** Test hook. */
export function resetJobTally(): void {
  jobTally.clear()
}

function exceeded(scope: "monthly" | "daily" | "job", used: number, limit: number): GatewayError {
  return {
    kind: "budget_exceeded",
    scope,
    reason: `budget:${scope}`,
    message: `The ${scope} AI token budget is used up (${used} of ${limit} tokens).`,
  }
}

/** Returns null when the call may proceed, else the typed budget error. */
export async function checkBudgets(args: {
  userId: string
  jobId?: string | null
}): Promise<GatewayError | null> {
  const month = await monthlyUsage(args.userId)
  if (month.limit > 0 && month.used >= month.limit) return exceeded("monthly", month.used, month.limit)

  const day = await dailyUsage(args.userId)
  if (day.limit > 0 && day.used >= day.limit) return exceeded("daily", day.used, day.limit)

  if (args.jobId) {
    const job = await jobUsage(args.jobId)
    if (job.limit > 0) {
      const used = Math.max(job.used, jobTally.get(args.jobId) ?? 0)
      if (used >= job.limit) return exceeded("job", used, job.limit)
    }
  }
  return null
}
