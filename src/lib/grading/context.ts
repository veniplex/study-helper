import "server-only"
import { and, eq, inArray } from "drizzle-orm"
import { db } from "@/db"
import { material, materialChunk, sourceRef, studyModule } from "@/db/schema"
import { CHUNK_LEVELS, type SourceOwnerType } from "@/lib/model"
import { getTopicChunks, type CourseChunk } from "@/lib/retrieval"
import { DEFAULT_PROFILE, type GradingChunk, type GradingProfile } from "./types"

/**
 * Server-side loaders the checks share: the course profile and the cited
 * chunks. Everything is scoped to the user.
 */

export async function loadProfile(moduleId: string | null | undefined): Promise<GradingProfile> {
  if (!moduleId) return DEFAULT_PROFILE
  const row = await db.query.studyModule.findFirst({
    where: eq(studyModule.id, moduleId),
    columns: { profile: true, language: true },
  })
  return {
    terminologyStrictness: row?.profile?.terminologyStrictness ?? DEFAULT_PROFILE.terminologyStrictness,
    ...(row?.profile?.answerConventions ? { answerConventions: row.profile.answerConventions } : {}),
    ...(row?.language ? { language: row.language } : {}),
  }
}

export const toGradingChunk = (c: CourseChunk): GradingChunk => ({
  id: c.chunkId,
  text: c.text,
  materialId: c.materialId,
  locator: c.locator,
  ...(c.headingPath?.length ? { heading: c.headingPath.join(" > ") } : {}),
})

/** The user's leaf chunks with these ids (ids of other users or unknown ids are simply absent). */
export async function loadChunksByIds(userId: string, ids: readonly string[]): Promise<GradingChunk[]> {
  const unique = [...new Set(ids)].slice(0, 40)
  if (unique.length === 0) return []
  const rows = await db
    .select({
      id: materialChunk.id,
      materialId: materialChunk.materialId,
      content: materialChunk.content,
      locator: materialChunk.locator,
      headingPath: materialChunk.headingPath,
    })
    .from(materialChunk)
    .innerJoin(material, eq(materialChunk.materialId, material.id))
    .where(and(inArray(materialChunk.id, unique), eq(material.userId, userId), eq(materialChunk.level, CHUNK_LEVELS.leaf)))
  const byId = new Map(rows.map((r) => [r.id, r]))
  // Keep the caller's order (citation order).
  return unique.flatMap((id) => {
    const r = byId.get(id)
    return r
      ? [
          {
            id: r.id,
            text: r.content,
            materialId: r.materialId,
            locator: r.locator,
            ...(r.headingPath?.length ? { heading: r.headingPath.join(" > ") } : {}),
          },
        ]
      : []
  })
}

/** Chunk ids cited by `source_ref` rows of these owners. */
export async function sourceRefChunkIds(
  userId: string,
  owners: { ownerType: SourceOwnerType; ownerId: string }[]
): Promise<string[]> {
  const out: string[] = []
  for (const type of new Set(owners.map((o) => o.ownerType))) {
    const ids = owners.filter((o) => o.ownerType === type).map((o) => o.ownerId)
    if (ids.length === 0) continue
    const rows = await db
      .select({ chunkId: sourceRef.chunkId })
      .from(sourceRef)
      .where(and(eq(sourceRef.userId, userId), eq(sourceRef.ownerType, type), inArray(sourceRef.ownerId, ids)))
    for (const r of rows) if (r.chunkId) out.push(r.chunkId)
  }
  return out
}

/** A topic's chunks for the user, as grading chunks (empty for a topic of someone else). */
export async function topicGradingChunks(userId: string, topicId: string | null | undefined, limit = 10): Promise<GradingChunk[]> {
  if (!topicId) return []
  return (await getTopicChunks(userId, topicId)).slice(0, limit).map(toGradingChunk)
}
