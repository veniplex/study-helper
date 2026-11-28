import { NextResponse } from "next/server"
import { getSession } from "@/lib/auth/session"
import { listStreamJobs } from "@/lib/jobs/ai-job-queries"
import { createJobStream, SSE_HEADERS } from "@/lib/jobs/stream"
import { checkRateLimit, tooManyRequests } from "@/lib/rate-limit"

/**
 * `GET /api/jobs/stream?moduleId=...&jobId=...`: Server-Sent Events with the
 * progress of the signed-in user's AI jobs (concept 8.2). A snapshot on connect,
 * then one `job` event whenever a job's state changes. Owner-scoped in the query,
 * closes when the client goes away and recycles itself after a few minutes
 * (the browser's EventSource reconnects on its own).
 */
export const dynamic = "force-dynamic"

export async function GET(request: Request) {
  const session = await getSession()
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  // Reconnects are cheap; this only stops a runaway client from opening streams in a loop.
  if (!checkRateLimit(`job-stream:${session.user.id}`, 30, 60_000)) return tooManyRequests()

  const url = new URL(request.url)
  const moduleId = url.searchParams.get("moduleId")
  const jobId = url.searchParams.get("jobId")
  const userId = session.user.id
  const stream = createJobStream({
    signal: request.signal,
    fetchJobs: () => listStreamJobs(userId, { moduleId, jobId }),
  })
  return new Response(stream, { headers: SSE_HEADERS })
}
