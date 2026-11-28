import { NextResponse } from "next/server"
import { z } from "zod"
import { getSession } from "@/lib/auth/session"
import { getTopicDetail, topicBelongsToModule } from "@/lib/knowledge/queries"
import { patchTopic } from "@/lib/knowledge/topic-edits"
import { ownModule } from "@/lib/studies/access"

const patchSchema = z
  .object({
    title: z.string().max(300).optional(),
    summary: z.string().max(2000).nullable().optional(),
    parentId: z.string().max(100).nullable().optional(),
    position: z.number().int().min(0).optional(),
    relevant: z.boolean().optional(),
    deleted: z.boolean().optional(),
    mergeInto: z.string().max(100).optional(),
  })
  .strict()

type Params = { params: Promise<{ id: string; topicId: string }> }

/** Session, course ownership and "the topic belongs to this course"; null response = allowed. */
async function authorize(params: Params["params"]) {
  const session = await getSession()
  if (!session) return { response: NextResponse.json({ error: "Unauthorized" }, { status: 401 }) } as const
  const { id, topicId } = await params
  try {
    await ownModule(id, session.user.id)
  } catch {
    return { response: NextResponse.json({ error: "Not found" }, { status: 404 }) } as const
  }
  if (!(await topicBelongsToModule(session.user.id, topicId, id))) {
    return { response: NextResponse.json({ error: "Not found" }, { status: 404 }) } as const
  }
  return { response: null, userId: session.user.id, topicId } as const
}

/** `GET /api/courses/[id]/topics/[topicId]`: the topic with its ready elements and their sources. */
export async function GET(_request: Request, { params }: Params) {
  const auth = await authorize(params)
  if (auth.response) return auth.response
  const detail = await getTopicDetail(auth.userId, auth.topicId)
  if (!detail) return NextResponse.json({ error: "Not found" }, { status: 404 })
  return NextResponse.json(detail, { headers: { "Cache-Control": "no-store" } })
}

/** `PATCH /api/courses/[id]/topics/[topicId]` (concept 8.2): learner edits to the topic map. */
export async function PATCH(request: Request, { params }: Params) {
  const auth = await authorize(params)
  if (auth.response) return auth.response
  const parsed = patchSchema.safeParse(await request.json().catch(() => null))
  if (!parsed.success) return NextResponse.json({ error: "Invalid body" }, { status: 400 })
  const res = await patchTopic(auth.userId, auth.topicId, parsed.data)
  if (!res.ok) {
    return NextResponse.json({ error: res.error }, { status: res.error === "not_found" ? 404 : 422 })
  }
  return NextResponse.json({ ok: true })
}
