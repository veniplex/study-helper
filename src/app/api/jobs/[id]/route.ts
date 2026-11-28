import { NextResponse } from "next/server"
import { getSession } from "@/lib/auth/session"
import { getJobDto } from "@/lib/jobs/ai-job-queries"

/**
 * `GET /api/jobs/[id]`: status of one AI job of the signed-in user (concept 8.2).
 * 404 for unknown ids and for other users' jobs alike.
 */
export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await getSession()
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  const { id } = await params
  const job = await getJobDto(session.user.id, id)
  if (!job) return NextResponse.json({ error: "Not found" }, { status: 404 })
  return NextResponse.json(job, { headers: { "Cache-Control": "no-store" } })
}
