import { NextResponse } from "next/server"
import { z } from "zod"
import { getSession } from "@/lib/auth/session"
import { badRequest, notFound, readJson, targetErrorResponse, unauthorized } from "@/lib/grading/http"
import { getAttemptGrading, gradeInlineOrJob, GradingTargetError } from "@/lib/grading/service"

/**
 * `POST /api/attempts/[id]/grade` (concept 8.2): grades, or re-grades, one stored
 * open attempt with F13. Body (optional): `{ "force": boolean, "async": boolean }`.
 * `force` skips the grading cache (a real re-grade; the new grading is the newest
 * and replaces a disputed one). `async` queues the grading as an AI job at once.
 *
 * - 200 `{ mode: "inline", result }`: the grading finished within the inline
 *   deadline. `result.status` is `graded` (with the 7.3 result, `grader`
 *   `ai` or `rule`) or `self_grade` (the rubric for self-grading, with a reference
 *   result when the model was unsure).
 * - 202 `{ mode: "job", jobId }`: follow the job on `/api/jobs/stream`, then read
 *   the result with `GET` on this route.
 * - 404 for unknown attempts and other users' attempts alike; 409 when the
 *   attempt is not an open block.
 *
 * `GET` returns the newest grading of the attempt (the result of a finished job).
 */

const bodySchema = z.object({ force: z.boolean().optional(), async: z.boolean().optional() })

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await getSession()
  if (!session) return unauthorized()
  const { id } = await params
  const raw = await readJson(request)
  const body = bodySchema.safeParse(raw ?? {})
  if (!body.success) return badRequest()
  try {
    const out = await gradeInlineOrJob(session.user.id, id, {
      force: body.data.force,
      ...(body.data.async ? { timeoutMs: 0 } : {}),
    })
    if (out.mode === "job") return NextResponse.json({ mode: "job", jobId: out.jobId }, { status: 202, headers: { "Cache-Control": "no-store" } })
    return NextResponse.json({ mode: "inline", result: out.result }, { headers: { "Cache-Control": "private, no-store" } })
  } catch (error) {
    if (error instanceof GradingTargetError) return targetErrorResponse(error)
    throw error
  }
}

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await getSession()
  if (!session) return unauthorized()
  const { id } = await params
  const state = await getAttemptGrading(session.user.id, id)
  if (!state) return notFound()
  return NextResponse.json(state, { headers: { "Cache-Control": "private, no-store" } })
}
