import "server-only"
import { and, eq, inArray } from "drizzle-orm"
import { db } from "@/db"
import { material, studyModule } from "@/db/schema"
import { outlineFingerprint, saveOutline, type SaveOutlineResult } from "@/lib/ai/generation/outline"
import { buildTopicMap, type TopicMapMaterial } from "@/lib/llm/functions/build-topic-map"
import type { GatewayError } from "@/lib/llm/types"
import { listCourseChunks } from "@/lib/retrieval"
import type { FunctionContext } from "./types"

export type TopicMapRunResult = {
  save: SaveOutlineResult
  warnings: string[]
  windows: number
  chunkCount: number
  uncoveredChunks: number
  promptVersion: string
}

/**
 * F02 end to end for one course: load the leaf chunks (2.0 chunks only: a chunk
 * without heading path has no usable locator), build the map, persist it as the
 * next outline version (`saveOutline`, which keeps ids and learner edits).
 */
export async function runBuildTopicMap(
  args: { userId: string; moduleId: string },
  ctx: FunctionContext
): Promise<{ ok: true; value: TopicMapRunResult } | { ok: false; error: GatewayError }> {
  const { userId, moduleId } = args
  const chunks = await listCourseChunks(userId, moduleId, { onlyV2: true })
  if (chunks.length === 0) {
    return {
      ok: false,
      error: {
        kind: "invalid_output",
        reason: "no_material",
        message: "The course has no indexed material with source locations yet.",
      },
    }
  }
  const course = await db.query.studyModule.findFirst({
    where: eq(studyModule.id, moduleId),
    columns: { profile: true, language: true },
  })

  // Materials in reading order (first appearance among the chunks) with their document summaries.
  const materialIds = [...new Set(chunks.map((c) => c.materialId))]
  const rows = await db
    .select({ id: material.id, name: material.name, summary: material.summary })
    .from(material)
    .where(and(inArray(material.id, materialIds), eq(material.userId, userId)))
  const byId = new Map(rows.map((r) => [r.id, r]))
  const materials: TopicMapMaterial[] = materialIds.map((id) => ({
    id,
    name: byId.get(id)?.name ?? "",
    summary: byId.get(id)?.summary ?? null,
  }))

  const out = await buildTopicMap(
    {
      chunks: chunks.map((c) => ({
        id: c.chunkId,
        text: c.text,
        materialId: c.materialId,
        materialName: c.materialName,
        locator: c.locator,
        headingPath: c.headingPath,
      })),
      materials,
      profile: course?.profile ?? null,
    },
    { ...ctx, userId, moduleId, language: course?.language ?? undefined }
  )
  if (!out.ok) return { ok: false, error: out.error }

  const { topics, warnings, windows, uncoveredChunkIds } = out.envelope.result
  const save = await saveOutline({
    userId,
    moduleId,
    mode: "map",
    fingerprint: await outlineFingerprint(userId, moduleId),
    topics: topics.map((t) => ({
      key: t.key,
      title: t.title,
      summary: t.summary,
      weight: t.weight,
      parentKey: t.parentKey,
      prerequisiteKeys: t.prerequisiteKeys,
      sourceMaterialIds: t.materialIds,
      chunkIds: t.chunkIds,
      status: t.status,
      effort: t.effort,
    })),
  })
  return {
    ok: true,
    value: {
      save,
      warnings,
      windows,
      chunkCount: chunks.length,
      uncoveredChunks: uncoveredChunkIds.length,
      promptVersion: out.envelope.prompt_version,
    },
  }
}
