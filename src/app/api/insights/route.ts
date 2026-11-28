import { NextResponse } from "next/server"
import { getSession } from "@/lib/auth/session"
import { getInsights } from "@/lib/dashboard/insights"

/**
 * GET /api/insights (concept 8.2): the week's statistics plus three short
 * statements with one recommended action each (F20). The statements are
 * written from aggregated numbers only; without an AI model they come from
 * templates in the learner's language, so this endpoint always answers.
 * `?lang=de|en` overrides the language of `user_prefs.locale`; `?refresh=1`
 * regenerates a cached model narrative.
 */
export async function GET(req: Request) {
  const session = await getSession()
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  const url = new URL(req.url)
  const insights = await getInsights(session.user.id, {
    language: url.searchParams.get("lang"),
    refresh: url.searchParams.get("refresh") === "1",
  })
  return NextResponse.json(insights, { headers: { "Cache-Control": "private, no-store" } })
}
