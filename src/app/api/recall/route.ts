import { NextResponse } from "next/server"
import { z } from "zod"
import { getSession } from "@/lib/auth/session"
import { badRequest, gatewayErrorResponse, notFound, readJson, unauthorized } from "@/lib/grading/http"
import { runRecall } from "@/lib/grading/recall"

/**
 * `POST /api/recall` (concept 8.2, F14): `{ "topicId", "text", "clientId"? }`.
 * `text` is the learner's brain dump. `clientId` (uuid) makes a repeat idempotent
 * (stored result, no model call, no new attempts).
 *
 * - 200 `{ kind: "checked", replay, result, attempts, topicAttemptId }`: `result` has
 *   `covered` (element, matching quote), `missed`, `wrong` (elements stated
 *   wrongly), `errors` (quote, note, sources), `feedback` (right, missing, wrong)
 *   and `sources`. `attempts` lists the schedule effect: covered → `good`,
 *   wrong → `again`; missed elements get none (see `recall-mapping.ts`).
 * - 200 `{ kind: "integrity", offer, signals }`: the text looks like a pasted
 *   assignment (9.2); nothing was graded or recorded.
 * - 404 unknown or foreign topic; 422 empty text; 409 topic without knowledge
 *   elements; 429/503/502 typed model errors.
 */
const bodySchema = z.object({
  topicId: z.string().min(1).max(100),
  text: z.string().min(1).max(8_000),
  clientId: z.uuid().optional(),
})

export async function POST(request: Request) {
  const session = await getSession()
  if (!session) return unauthorized()
  const body = bodySchema.safeParse(await readJson(request))
  if (!body.success) return badRequest()
  const run = await runRecall(session.user.id, body.data.topicId, body.data.text, { clientId: body.data.clientId })
  if (!run) return notFound()
  if (run.kind === "error") return gatewayErrorResponse(run.error)
  if (run.kind === "integrity") {
    return NextResponse.json({ kind: "integrity", offer: run.verdict.offer, signals: run.verdict.signals })
  }
  return NextResponse.json(run, { headers: { "Cache-Control": "private, no-store" } })
}
