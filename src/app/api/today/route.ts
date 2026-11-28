import { NextResponse } from "next/server"
import { getSession } from "@/lib/auth/session"
import { getTodayQueueWithPlan } from "@/lib/today-server"

/**
 * GET /api/today — the session queue for the learner's local today (concept
 * 8.2): due memory states, the plan's new material and not-yet-migrated 1.x
 * cards, grouped by course and topic, with time estimates. No AI involved.
 */
export async function GET() {
  const session = await getSession()
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  const queue = await getTodayQueueWithPlan(session.user.id)
  return NextResponse.json(queue, { headers: { "Cache-Control": "private, no-store" } })
}
