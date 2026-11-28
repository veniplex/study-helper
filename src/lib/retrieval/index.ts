import "server-only"
import { and, asc, eq, inArray } from "drizzle-orm"
import { db } from "@/db"
import { material, materialChunk, outlineTopic, studyModule, topicChunk } from "@/db/schema"
import { hybridSearch } from "@/lib/ai/rag"
import { CHUNK_LEVELS, type ChunkLocator } from "@/lib/model"
import { getSetting } from "@/lib/settings"
import { textSearchConfigFor, type TextSearchConfig } from "./text-config"

export { textSearchConfigFor, STORED_TSV_CONFIG } from "./text-config"
export type { TextSearchConfig } from "./text-config"

/**
 * Retrieval API (concept section 2, item 4): the one way grounded functions
 * read the knowledge store. Everything is scoped to one user AND one course
 * (`module`), so a function can never see another learner's or another
 * course's chunks. Only leaf chunks (level 0) come back: summaries are not
 * citable.
 */

/** A leaf chunk with everything needed to cite it. */
export type CourseChunk = {
  chunkId: string
  materialId: string
  materialName: string
  chunkIndex: number
  /** Null for chunks made before 2.0 (until re-ingestion) and some OCR/audio text. */
  locator: ChunkLocator | null
  /** Null = a 1.x chunk that was not re-ingested yet. */
  headingPath: string[] | null
  text: string
}

export type RetrievedChunk = CourseChunk & {
  /** Vector cosine similarity (0 for a purely lexical hit); the list order is the fused rank. */
  score: number
  rank: number
}

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" })

/** Reading order of materials: natural name order (Lecture 2 before Lecture 10), then id. */
function compareMaterials(a: { name: string; id: string }, b: { name: string; id: string }): number {
  return collator.compare(a.name, b.name) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
}

/** Text-search configuration for a course, from `module.language`. */
export async function getCourseTextConfig(moduleId: string): Promise<TextSearchConfig> {
  const row = await db.query.studyModule.findFirst({
    where: eq(studyModule.id, moduleId),
    columns: { language: true },
  })
  return textSearchConfigFor(row?.language)
}

export type RetrieveOptions = {
  userId: string
  moduleId: string
  query: string
  /** Restrict to the chunks of these topics (via `topic_chunk`). */
  topicIds?: string[]
  /** Restrict to these materials. */
  materialIds?: string[]
  limit?: number
}

/**
 * Hybrid (vector + lexical) search restricted to one course, optionally to
 * topics and materials. Delegates to `hybridSearch`, so ranking, the cosine
 * floor, the usage ledger and the monthly-cap degradation stay in one place.
 * The lexical leg uses the course's text-search configuration.
 */
export async function retrieveCourseChunks(opts: RetrieveOptions): Promise<RetrievedChunk[]> {
  const { userId, moduleId, query, limit = 8 } = opts
  if (!query.trim()) return []
  const where = [eq(material.moduleId, moduleId), eq(materialChunk.level, CHUNK_LEVELS.leaf)]
  if (opts.materialIds) {
    if (opts.materialIds.length === 0) return []
    where.push(inArray(materialChunk.materialId, opts.materialIds))
  }
  if (opts.topicIds) {
    if (opts.topicIds.length === 0) return []
    const linked = await db
      .select({ chunkId: topicChunk.chunkId })
      .from(topicChunk)
      .innerJoin(outlineTopic, eq(topicChunk.topicId, outlineTopic.id))
      .where(
        and(
          inArray(topicChunk.topicId, opts.topicIds),
          eq(outlineTopic.userId, userId),
          eq(outlineTopic.moduleId, moduleId)
        )
      )
    const ids = [...new Set(linked.map((r) => r.chunkId))]
    if (ids.length === 0) return []
    where.push(inArray(materialChunk.id, ids))
  }
  const config = await getCourseTextConfig(moduleId)
  const hits = await hybridSearch(userId, query, where, limit, config)
  const out: RetrievedChunk[] = []
  for (const hit of hits) {
    if (!hit.chunkId || hit.level !== CHUNK_LEVELS.leaf) continue
    out.push({
      chunkId: hit.chunkId,
      materialId: hit.materialId,
      materialName: hit.materialName,
      // chunk_index is not part of RagHit; the order inside a result is the rank.
      chunkIndex: -1,
      locator: hit.locator,
      headingPath: hit.headingPath,
      text: hit.content,
      score: hit.similarity,
      rank: out.length + 1,
    })
  }
  return out
}

type LeafRow = {
  id: string
  materialId: string
  materialName: string
  chunkIndex: number
  embeddingModel: string | null
}

/**
 * One row per (material, chunk index): a material can hold leaf chunks of
 * several embedding models after a model switch, and only one copy is wanted.
 * The copy made with the current default embedding model wins.
 */
async function loadLeafIndex(
  userId: string,
  moduleId: string,
  opts: { onlyV2?: boolean }
): Promise<LeafRow[]> {
  const rows = await db
    .select({
      id: materialChunk.id,
      materialId: materialChunk.materialId,
      materialName: material.name,
      chunkIndex: materialChunk.chunkIndex,
      embeddingModel: materialChunk.embeddingModel,
      headingPath: materialChunk.headingPath,
    })
    .from(materialChunk)
    .innerJoin(material, eq(materialChunk.materialId, material.id))
    .where(
      and(
        eq(material.userId, userId),
        eq(material.moduleId, moduleId),
        eq(materialChunk.level, CHUNK_LEVELS.leaf)
      )
    )
  const ai = await getSetting("ai")
  const preferred = ai?.defaultEmbeddingModel ?? null
  const byKey = new Map<string, LeafRow>()
  for (const row of rows) {
    if (opts.onlyV2 && row.headingPath === null) continue
    const key = `${row.materialId}:${row.chunkIndex}`
    const prev = byKey.get(key)
    if (!prev || (row.embeddingModel === preferred && prev.embeddingModel !== preferred)) {
      byKey.set(key, row)
    }
  }
  return [...byKey.values()].sort(
    (a, b) =>
      compareMaterials(
        { name: a.materialName, id: a.materialId },
        { name: b.materialName, id: b.materialId }
      ) || a.chunkIndex - b.chunkIndex
  )
}

async function loadChunkRows(ids: string[]): Promise<Map<string, CourseChunk>> {
  const out = new Map<string, CourseChunk>()
  const BATCH = 500
  for (let i = 0; i < ids.length; i += BATCH) {
    const rows = await db
      .select({
        id: materialChunk.id,
        materialId: materialChunk.materialId,
        materialName: material.name,
        chunkIndex: materialChunk.chunkIndex,
        locator: materialChunk.locator,
        headingPath: materialChunk.headingPath,
        content: materialChunk.content,
      })
      .from(materialChunk)
      .innerJoin(material, eq(materialChunk.materialId, material.id))
      .where(inArray(materialChunk.id, ids.slice(i, i + BATCH)))
    for (const r of rows) {
      out.set(r.id, {
        chunkId: r.id,
        materialId: r.materialId,
        materialName: r.materialName,
        chunkIndex: r.chunkIndex,
        locator: r.locator,
        headingPath: r.headingPath,
        text: r.content,
      })
    }
  }
  return out
}

/**
 * All leaf chunks of a course in reading order (material order, then chunk
 * index): the input of F02. `onlyV2` drops 1.x chunks that were not re-ingested
 * (no heading path), which have no usable locator.
 */
export async function listCourseChunks(
  userId: string,
  moduleId: string,
  opts: { onlyV2?: boolean } = {}
): Promise<CourseChunk[]> {
  const index = await loadLeafIndex(userId, moduleId, opts)
  const rows = await loadChunkRows(index.map((r) => r.id))
  return index.map((r) => rows.get(r.id)).filter((c): c is CourseChunk => Boolean(c))
}

/** Leaf chunks of the course, and how many of them are 2.0 chunks (have a heading path). */
export async function countCourseChunks(
  userId: string,
  moduleId: string
): Promise<{ total: number; v2: number }> {
  const all = await loadLeafIndex(userId, moduleId, {})
  const v2 = await loadLeafIndex(userId, moduleId, { onlyV2: true })
  return { total: all.length, v2: v2.length }
}

/**
 * The chunks a topic relies on (F02 output), in reading order. Empty for a
 * topic of another user. Chunks of a re-ingested material are gone until the
 * topic map is rebuilt (links cascade with the chunk rows).
 */
export async function getTopicChunks(userId: string, topicId: string): Promise<CourseChunk[]> {
  const rows = await db
    .select({
      id: materialChunk.id,
      materialId: materialChunk.materialId,
      materialName: material.name,
      chunkIndex: materialChunk.chunkIndex,
      locator: materialChunk.locator,
      headingPath: materialChunk.headingPath,
      content: materialChunk.content,
      position: topicChunk.position,
    })
    .from(topicChunk)
    .innerJoin(outlineTopic, eq(topicChunk.topicId, outlineTopic.id))
    .innerJoin(materialChunk, eq(topicChunk.chunkId, materialChunk.id))
    .innerJoin(material, eq(materialChunk.materialId, material.id))
    .where(
      and(
        eq(topicChunk.topicId, topicId),
        eq(outlineTopic.userId, userId),
        // The chunk's material must belong to the same course and learner as the topic.
        eq(material.userId, userId),
        eq(material.moduleId, outlineTopic.moduleId),
        eq(materialChunk.level, CHUNK_LEVELS.leaf)
      )
    )
    .orderBy(asc(topicChunk.position), asc(materialChunk.chunkIndex))
  return rows.map((r) => ({
    chunkId: r.id,
    materialId: r.materialId,
    materialName: r.materialName,
    chunkIndex: r.chunkIndex,
    locator: r.locator,
    headingPath: r.headingPath,
    text: r.content,
  }))
}

/**
 * `n` leaf chunks spread evenly over the course in reading order, for
 * functions that need a representative sample (F04). Returns fewer when the
 * course has fewer chunks.
 */
export async function sampleCourseChunks(
  userId: string,
  moduleId: string,
  n: number,
  opts: { onlyV2?: boolean } = {}
): Promise<CourseChunk[]> {
  if (n <= 0) return []
  const index = await loadLeafIndex(userId, moduleId, opts)
  if (index.length === 0) return []
  const picked: LeafRow[] = []
  if (index.length <= n) picked.push(...index)
  else {
    const step = index.length / n
    for (let i = 0; i < n; i++) {
      picked.push(index[Math.min(index.length - 1, Math.floor(i * step + step / 2))]!)
    }
  }
  const rows = await loadChunkRows(picked.map((r) => r.id))
  return picked.map((r) => rows.get(r.id)).filter((c): c is CourseChunk => Boolean(c))
}
