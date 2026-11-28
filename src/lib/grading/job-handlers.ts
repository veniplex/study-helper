import "server-only"
import { registerJobHandler, type JobContext, type JobOutcome } from "@/lib/jobs/ai-job"
import { PracticeNotFoundError } from "@/lib/practice/attempts"
import { gradeAttempt, GradingTargetError } from "./service"

/**
 * AI job handler of the grading package, registered with the runner in
 * `src/lib/jobs/ai-job.ts`:
 *
 *   grade-attempt   F13 for one stored open attempt (`input_ref.ids[0]`)
 *
 * Used when the inline deadline of `gradeInlineOrJob` passed. The result is
 * the stored `grading` row (the client reads it from
 * `GET /api/attempts/[id]/grade`); the job records a short summary in its params.
 * A budget stop or an unavailable model is not a failure: the outcome is the
 * self-grade offer, recorded as `result.status = "self_grade"`.
 */

export const GRADE_ATTEMPT_HANDLER = "grade-attempt"

async function gradeAttemptHandler(ctx: JobContext): Promise<JobOutcome> {
  const attemptId = ctx.job.inputRef.ids[0]
  if (!attemptId) return { status: "failed", error: "No attempt." }
  await ctx.progress({ done: 0, total: 1, stage: "grading", label: "Grading your answer" })
  try {
    const res = await gradeAttempt(ctx.userId, attemptId, {
      force: ctx.params.force === true,
      fn: ctx.fn,
    })
    await ctx.setPromptVersion("F13")
    await ctx.setParams({
      result:
        res.status === "graded"
          ? { status: "graded", gradingId: res.gradingId, grader: res.grader }
          : { status: "self_grade", reason: res.reason, gradingId: res.gradingId },
    })
    return { status: "completed" }
  } catch (error) {
    if (error instanceof GradingTargetError || error instanceof PracticeNotFoundError) {
      return { status: "failed", error: "The answer to grade was not found." }
    }
    throw error
  }
}

registerJobHandler(GRADE_ATTEMPT_HANDLER, gradeAttemptHandler)
