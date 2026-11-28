import { NextResponse } from "next/server"
import { z } from "zod"
import { getSession } from "@/lib/auth/session"
import { badRequest, gatewayErrorResponse, notFound, readJson, unauthorized } from "@/lib/grading/http"
import { runExplain } from "@/lib/grading/explain"

/**
 * `POST /api/explain` (concept 8.2, F15): `{ "elementId", "text", "clientId"? }`.
 * `text` is the learner's explanation (a speech transcript is the caller's job).
 * `clientId` (uuid) makes a repeat idempotent: same result, no second attempt.
 *
 * - 200 `{ kind: "checked", replay, result, attemptId, rating, applied }`: `result` has
 *   `keyPoints`, `covered`, `missing`, `wrong`, exactly one `followUpQuestion`,
 *   `feedback` (right, missing, wrong), `sources`, `score` (0-100). An attempt on
 *   the element was recorded; `rating` is the FSRS rating it produced.
 * - 200 `{ kind: "integrity", offer, signals }`: the text looks like a pasted
 *   assignment (9.2). Nothing was graded or recorded; the UI offers an
 *   explanation, an outline of the method and practice on similar tasks.
 * - 404 unknown or foreign element; 422 empty text; 429/503/502 typed model errors
 *   `{ error: { kind, message, reason } }`.
 */
const bodySchema = z.object({
  elementId: z.string().min(1).max(100),
  text: z.string().min(1).max(6_000),
  clientId: z.uuid().optional(),
})

export async function POST(request: Request) {
  const session = await getSession()
  if (!session) return unauthorized()
  const body = bodySchema.safeParse(await readJson(request))
  if (!body.success) return badRequest()
  const run = await runExplain(session.user.id, body.data.elementId, body.data.text, { clientId: body.data.clientId })
  if (!run) return notFound()
  if (run.kind === "error") return gatewayErrorResponse(run.error)
  if (run.kind === "integrity") {
    return NextResponse.json({ kind: "integrity", offer: run.verdict.offer, signals: run.verdict.signals })
  }
  return NextResponse.json(run, { headers: { "Cache-Control": "private, no-store" } })
}
