import { NextResponse } from "next/server"
import { z } from "zod"
import { getSession } from "@/lib/auth/session"
import { startCourseKnowledgeJob } from "@/lib/knowledge/orchestrate"
import { checkRateLimit, tooManyRequests } from "@/lib/rate-limit"
import { ownModule } from "@/lib/studies/access"

const bodySchema = z.object({ force: z.boolean().optional() }).strict()

/**
 * `POST /api/courses/[id]/topics/generate`: starts the course knowledge job (F04,
 * F02, F03 per topic as one resumable job) and returns its id; follow it with
 * `GET /api/jobs/[id]` or `GET /api/jobs/stream`. A second call while it runs
 * returns the running job (`joined: true`). 503 with the reason when no model is
 * configured.
 */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await getSession()
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  if (!checkRateLimit(`knowledge-start:${session.user.id}`, 6, 60_000)) return tooManyRequests()
  const { id } = await params
  try {
    await ownModule(id, session.user.id)
  } catch {
    return NextResponse.json({ error: "Not found" }, { status: 404 })
  }
  const raw = await request.text()
  const body = bodySchema.safeParse(raw.trim() ? safeJson(raw) : {})
  if (!body.success) return NextResponse.json({ error: "Invalid body" }, { status: 400 })

  const res = await startCourseKnowledgeJob({ userId: session.user.id, moduleId: id, force: body.data.force })
  if (!res.ok) {
    return NextResponse.json({ error: res.error.message, reason: res.error.reason, kind: res.error.kind }, { status: 503 })
  }
  return NextResponse.json({ jobId: res.jobId, joined: res.joined }, { status: res.joined ? 200 : 202 })
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}
