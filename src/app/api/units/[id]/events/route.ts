import { NextResponse } from "next/server"
import { getSession } from "@/lib/auth/session"
import { processUnitEvents, unitEventsBodySchema } from "@/lib/grading/events"
import { badRequest, notFound, readJson, unauthorized } from "@/lib/grading/http"

/**
 * `POST /api/units/[id]/events` (concept 5.3, 7.3, 8.2): the renderer's events.
 *
 * Body: `{ "events": [ ... ] }` (1-100), each with a client-generated
 * `clientEventId` (the idempotency key: a replay changes nothing):
 * - `{ type: "block_answered", clientEventId, blockId, answer, attempts, timeMs?,
 *   confidence?, at, variables?, score?, maxScore?, correct? }`: `at` is epoch
 *   milliseconds (the renderer's) or ISO; `variables` are slider-bound values for
 *   `numeric.answer_expr`; `score`/`maxScore`/`correct` are never trusted.
 * - `{ type: "unit_finished", clientEventId, at, durationMs?, startedAt? }`
 * - `{ type: "unit_started", ... }` is acknowledged and ignored.
 *
 * Response `{ unitId, results }`, one result per event in order:
 * - closed block: `{ status: "recorded", kind: "closed", score, maxScore, correct,
 *   clientScoreDiffers, attemptId, replay }`: the SERVER score.
 * - open block: `{ status: "recorded", kind: "open", attemptId, replay, grading }`
 *   with `grading` = `{ mode: "inline", result }` (graded or self-grade offer within
 *   the inline deadline), `{ mode: "job", jobId }` (follow the job, then read
 *   `GET /api/attempts/[attemptId]/grade`) or `{ mode: "none", reason }`.
 * - `unit_finished`: `{ status: "recorded", introduced, applied, replay }`.
 * - `{ status: "rejected", reason }` for one bad event (unknown block, invalid
 *   answer shape, invalid time, ...); the other events are still processed.
 * 404 when the unit is not the caller's or not `ready`.
 */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await getSession()
  if (!session) return unauthorized()
  const { id } = await params
  const body = unitEventsBodySchema.safeParse(await readJson(request))
  if (!body.success) return badRequest(body.error.issues.slice(0, 3).map((i) => `${i.path.join(".")}: ${i.message}`))
  const results = await processUnitEvents(session.user.id, id, body.data.events)
  if (!results) return notFound()
  return NextResponse.json({ unitId: id, results }, { headers: { "Cache-Control": "private, no-store" } })
}
