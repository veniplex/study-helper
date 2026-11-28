import { NextResponse } from "next/server"
import { getSession } from "@/lib/auth/session"
import { notFound, unauthorized } from "@/lib/grading/http"
import { PracticeNotFoundError } from "@/lib/practice/attempts"
import { disputeGrading } from "@/lib/practice/grading"

/**
 * `POST /api/gradings/[id]/dispute` (concept 7.3, 8.2): the learner disputes a
 * grading with one tap. Only the newest grading of an attempt can be disputed
 * (`{ disputed: false }` otherwise). A disputed grading is stored for evaluation
 * and its element is excluded from readiness until a newer grading (re-grade or
 * self-grade) exists. 404 for unknown gradings and other users' gradings alike.
 */
export async function POST(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await getSession()
  if (!session) return unauthorized()
  const { id } = await params
  try {
    const r = await disputeGrading(session.user.id, id)
    return NextResponse.json({ disputed: r.disputed }, { headers: { "Cache-Control": "no-store" } })
  } catch (error) {
    if (error instanceof PracticeNotFoundError) return notFound()
    throw error
  }
}
