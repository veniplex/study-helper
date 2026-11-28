import { NextResponse } from "next/server"
import { getSession } from "@/lib/auth/session"
import { getTopicMap } from "@/lib/knowledge/queries"
import { ownModule } from "@/lib/studies/access"

/** `GET /api/courses/[id]/topics`: the topic map with status, element counts, thin flags and sources. */
export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await getSession()
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  const { id } = await params
  try {
    await ownModule(id, session.user.id)
  } catch {
    return NextResponse.json({ error: "Not found" }, { status: 404 })
  }
  return NextResponse.json(await getTopicMap(session.user.id, id), { headers: { "Cache-Control": "no-store" } })
}
