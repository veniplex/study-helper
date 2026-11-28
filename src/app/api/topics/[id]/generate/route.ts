import { NextResponse } from "next/server"
import { z } from "zod"
import { getSession } from "@/lib/auth/session"
import { startTopicGeneration } from "@/lib/items/orchestrate"
import { checkRateLimit, tooManyRequests } from "@/lib/rate-limit"

/**
 * `POST /api/topics/[id]/generate` (concept 8.2). Body:
 * `{ "kinds": ["cards", "questions", "unit"], "pattern": null }`, plus an optional
 * `"regenerate": true`. Starts ONE AI job for cards and questions (idempotent: a
 * running or paused one is joined or resumed) and answers 202 with the job id for
 * `GET /api/jobs/[id]`.
 *
 * `"unit"` belongs to the unit generator, which registers itself in
 * `UNIT_GENERATORS`; until then it is answered with a typed `not_available`
 * error in `unit` (the other kinds still start; `unit` alone gets 501).
 * Errors: 401 no session, 400 bad body, 404 unknown or foreign topic, 409 no model
 * configured, 429 too many requests.
 */
const bodySchema = z.object({
  kinds: z.array(z.enum(["cards", "questions", "unit"])).min(1).max(3),
  pattern: z.string().max(40).nullable().optional(),
  regenerate: z.boolean().optional(),
})

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await getSession()
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  if (!checkRateLimit(`items-start:${session.user.id}`, 8, 60_000)) return tooManyRequests()
  const body = bodySchema.safeParse(await request.json().catch(() => null))
  if (!body.success) {
    return NextResponse.json({ error: { kind: "invalid_request", message: "Expected {kinds: (cards|questions|unit)[], pattern?, regenerate?}." } }, { status: 400 })
  }
  const { id } = await params
  const res = await startTopicGeneration({ userId: session.user.id, topicId: id, ...body.data })
  if (!res.ok) {
    const status = { not_found: 404, unavailable: 409, not_available: 501, invalid_request: 400 }[res.error.kind]
    return NextResponse.json({ error: res.error }, { status })
  }
  return NextResponse.json(
    { jobId: res.jobId, joined: res.joined, resumed: res.resumed, kinds: res.kinds, ...(res.unit ? { unit: res.unit } : {}) },
    { status: 202, headers: { "Cache-Control": "no-store" } }
  )
}
