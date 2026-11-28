import "server-only"
import { and, asc, eq, inArray, isNotNull, ne, sql } from "drizzle-orm"
import { db } from "@/db"
import { deleteSourceRefs } from "@/db/polymorphic"
import {
  attempt,
  item,
  itemElement,
  knowledgeElement,
  material,
  materialChunk,
  moduleGoal,
  outlineTopic,
  sourceRef,
  studyModule,
} from "@/db/schema"
import type { PromptChunk } from "@/lib/knowledge/types"
import { CHUNK_LEVELS, type ChunkLocator, type ContentOrigin, type ContentStatus, type CourseProfile, type ItemKind, type KnowledgeType, type CognitiveLevel } from "@/lib/model"
import type { ExamInfo } from "./prompt-helpers"
import type { AnyItemPayload, ItemValidationRecord } from "./types"

/** Database access of the item package. Everything is scoped by user id; foreign ids read as "not found". */

export type ElementCtx = {
  id: string
  type: KnowledgeType
  title: string
  statement: string
  difficulty: number | null
  /** False when the element's own grounding check did not run (small-model mode). */
  verified: boolean
  chunkIds: string[]
}

export type TopicContext = {
  topic: { id: string; title: string; moduleId: string }
  module: { id: string; language: string | null; profile: CourseProfile | null }
  exam: ExamInfo
  elements: ElementCtx[]
  /** The chunks the elements cite, by id. */
  chunks: Map<string, PromptChunk>
}

/** Leaf chunks of this user's course by id; chunks of another user or course never come back. */
export async function loadChunksByIds(userId: string, moduleId: string | null, ids: string[]): Promise<PromptChunk[]> {
  if (ids.length === 0) return []
  const rows = await db
    .select({
      id: materialChunk.id,
      materialId: materialChunk.materialId,
      materialName: material.name,
      locator: materialChunk.locator,
      headingPath: materialChunk.headingPath,
      content: materialChunk.content,
    })
    .from(materialChunk)
    .innerJoin(material, eq(materialChunk.materialId, material.id))
    .where(
      and(
        inArray(materialChunk.id, ids),
        eq(material.userId, userId),
        eq(materialChunk.level, CHUNK_LEVELS.leaf),
        ...(moduleId ? [eq(material.moduleId, moduleId)] : [])
      )
    )
  return rows.map((r) => ({
    id: r.id,
    text: r.content,
    materialId: r.materialId,
    materialName: r.materialName,
    locator: r.locator as ChunkLocator | null,
    headingPath: r.headingPath,
  }))
}

async function examInfo(moduleId: string): Promise<ExamInfo> {
  const goals = await db
    .select({ format: moduleGoal.format, config: moduleGoal.config, dueDate: moduleGoal.dueDate })
    .from(moduleGoal)
    .where(eq(moduleGoal.moduleId, moduleId))
    .orderBy(sql`${moduleGoal.dueDate} ASC NULLS LAST`, asc(moduleGoal.sortOrder))
  const format = goals.find((g) => g.format)?.format ?? null
  const styles = [...new Set(goals.flatMap((g) => g.config?.questionStyles ?? []))].slice(0, 8)
  const aids = goals.find((g) => g.config?.aidsAllowed !== undefined)?.config?.aidsAllowed ?? null
  return { format, questionStyles: styles, aidsAllowed: aids }
}

/**
 * Everything the generators need about one topic: its ready elements with the
 * chunks they cite, the course profile and the exam. Null for a topic that is
 * not the user's, not active, or deleted.
 */
export async function loadTopicContext(userId: string, topicId: string): Promise<TopicContext | null> {
  const topic = await db.query.outlineTopic.findFirst({
    where: and(eq(outlineTopic.id, topicId), eq(outlineTopic.userId, userId)),
  })
  if (!topic || topic.learnerState !== "active" || topic.mergedIntoId) return null
  const mod = await db.query.studyModule.findFirst({
    where: eq(studyModule.id, topic.moduleId),
    columns: { id: true, language: true, profile: true },
  })
  if (!mod) return null
  const rows = await db
    .select()
    .from(knowledgeElement)
    .where(and(eq(knowledgeElement.topicId, topicId), eq(knowledgeElement.userId, userId), eq(knowledgeElement.status, "ready")))
    .orderBy(asc(knowledgeElement.type), asc(knowledgeElement.title))
  const refs = rows.length
    ? await db
        .select({ ownerId: sourceRef.ownerId, chunkId: sourceRef.chunkId })
        .from(sourceRef)
        .where(and(eq(sourceRef.ownerType, "knowledge_element"), inArray(sourceRef.ownerId, rows.map((r) => r.id)), isNotNull(sourceRef.chunkId)))
        .orderBy(asc(sourceRef.createdAt))
    : []
  const chunkIdsOf = new Map<string, string[]>()
  for (const r of refs) {
    const list = chunkIdsOf.get(r.ownerId) ?? []
    if (r.chunkId && !list.includes(r.chunkId)) list.push(r.chunkId)
    chunkIdsOf.set(r.ownerId, list)
  }
  const chunks = new Map((await loadChunksByIds(userId, topic.moduleId, [...new Set(refs.map((r) => r.chunkId as string))])).map((c) => [c.id, c]))
  const elements: ElementCtx[] = rows
    // An element whose chunks are gone cannot be practised with grounded items.
    .map((r) => ({
      id: r.id,
      type: r.type,
      title: r.title,
      statement: r.statement,
      difficulty: r.difficulty,
      verified: (r.details as { verification?: string }).verification !== "unverified",
      chunkIds: (chunkIdsOf.get(r.id) ?? []).filter((id) => chunks.has(id)),
    }))
    .filter((e) => e.chunkIds.length > 0)
  return {
    topic: { id: topic.id, title: topic.title, moduleId: topic.moduleId },
    module: { id: mod.id, language: mod.language, profile: mod.profile ?? null },
    exam: await examInfo(topic.moduleId),
    elements,
    chunks,
  }
}

// ---- Items ----------------------------------------------------------------------------------------

export type StoredItem = {
  id: string
  kind: ItemKind
  level: CognitiveLevel
  status: ContentStatus
  origin: ContentOrigin
  payload: unknown
  validation: ItemValidationRecord | null
  promptVersion: string | null
  parentItemId: string | null
  elementIds: string[]
  embedding: number[] | null
  embeddingModel: string | null
  moduleId: string | null
}

/** Items linked to any of the elements (all statuses), with their element ids. */
export async function itemsOfElements(userId: string, elementIds: string[]): Promise<StoredItem[]> {
  if (elementIds.length === 0) return []
  const rows = await db
    .select({ item, elementId: itemElement.knowledgeElementId })
    .from(itemElement)
    .innerJoin(item, eq(itemElement.itemId, item.id))
    .where(and(inArray(itemElement.knowledgeElementId, elementIds), eq(item.userId, userId)))
  const byId = new Map<string, StoredItem>()
  for (const r of rows) {
    const cur = byId.get(r.item.id)
    if (cur) {
      if (!cur.elementIds.includes(r.elementId)) cur.elementIds.push(r.elementId)
      continue
    }
    byId.set(r.item.id, toStored(r.item, [r.elementId]))
  }
  return [...byId.values()]
}

export function toStored(row: typeof item.$inferSelect, elementIds: string[]): StoredItem {
  return {
    id: row.id,
    kind: row.kind,
    level: row.level,
    status: row.status,
    origin: row.origin,
    payload: row.payload,
    validation: (row.validation as ItemValidationRecord | null) ?? null,
    promptVersion: row.promptVersion,
    parentItemId: row.parentItemId,
    elementIds,
    embedding: row.embedding,
    embeddingModel: row.embeddingModel,
    moduleId: row.moduleId,
  }
}

/** Items by id (the user's own only), with their element ids. */
export async function itemsByIds(userId: string, ids: string[]): Promise<StoredItem[]> {
  if (ids.length === 0) return []
  const rows = await db
    .select({ item, elementId: itemElement.knowledgeElementId })
    .from(item)
    .leftJoin(itemElement, eq(itemElement.itemId, item.id))
    .where(and(inArray(item.id, ids), eq(item.userId, userId)))
  const byId = new Map<string, StoredItem>()
  for (const r of rows) {
    const cur = byId.get(r.item.id) ?? toStored(r.item, [])
    if (r.elementId && !cur.elementIds.includes(r.elementId)) cur.elementIds.push(r.elementId)
    byId.set(r.item.id, cur)
  }
  return [...byId.values()]
}

/** Ids among `ids` the user has attempted. Attempts are history: such items are never retired by generation. */
export async function attemptedItemIds(userId: string, ids: string[]): Promise<Set<string>> {
  if (ids.length === 0) return new Set()
  const rows = await db
    .selectDistinct({ id: attempt.ownerId })
    .from(attempt)
    .where(and(eq(attempt.userId, userId), eq(attempt.ownerType, "item"), inArray(attempt.ownerId, ids)))
  return new Set(rows.map((r) => r.id))
}

export type NewItem = {
  userId: string
  moduleId: string
  kind: ItemKind
  level: CognitiveLevel
  payload: AnyItemPayload | unknown
  validation: ItemValidationRecord
  promptVersion: string
  elementIds: string[]
  parentItemId?: string | null
  /** Cited chunks, in the order to show them. */
  sources: { chunk: PromptChunk; quote?: string }[]
  sortOrder?: number
}

/** Inserts items as `draft` with their element links and source refs, in one transaction. Returns the new ids in order. */
export async function insertDraftItems(rows: NewItem[]): Promise<string[]> {
  if (rows.length === 0) return []
  const ids = rows.map(() => crypto.randomUUID())
  await db.transaction(async (tx) => {
    for (const [i, r] of rows.entries()) {
      const id = ids[i] as string
      await tx.insert(item).values({
        id,
        userId: r.userId,
        moduleId: r.moduleId,
        parentItemId: r.parentItemId ?? null,
        kind: r.kind,
        payload: r.payload as never,
        level: r.level,
        status: "draft",
        origin: "generated",
        promptVersion: r.promptVersion,
        validation: r.validation,
        sortOrder: r.sortOrder ?? 0,
      })
      await tx.insert(itemElement).values(r.elementIds.map((knowledgeElementId) => ({ itemId: id, knowledgeElementId })))
      if (r.sources.length > 0) {
        await tx.insert(sourceRef).values(
          r.sources.map((s) => ({
            userId: r.userId,
            moduleId: r.moduleId,
            ownerType: "item" as const,
            ownerId: id,
            chunkId: s.chunk.id,
            materialId: s.chunk.materialId,
            locator: s.chunk.locator,
            materialName: s.chunk.materialName,
            quote: (s.quote ?? s.chunk.text.replace(/\s+/g, " ").trim().slice(0, 160)) || null,
          }))
        )
      }
    }
  })
  return ids
}

/** The cited chunks of items, by item id (from `source_ref`, so edits of the refs are honoured). */
export async function sourcesOfItems(userId: string, itemIds: string[]): Promise<Map<string, { chunkId: string | null; locator: ChunkLocator | null; materialName: string | null; materialId: string | null; quote: string | null }[]>> {
  const out = new Map<string, { chunkId: string | null; locator: ChunkLocator | null; materialName: string | null; materialId: string | null; quote: string | null }[]>()
  if (itemIds.length === 0) return out
  const rows = await db
    .select()
    .from(sourceRef)
    .where(and(eq(sourceRef.ownerType, "item"), eq(sourceRef.userId, userId), inArray(sourceRef.ownerId, itemIds)))
    .orderBy(asc(sourceRef.createdAt))
  for (const r of rows) {
    const list = out.get(r.ownerId) ?? []
    list.push({ chunkId: r.chunkId, locator: r.locator, materialName: r.materialName, materialId: r.materialId, quote: r.quote })
    out.set(r.ownerId, list)
  }
  return out
}

/** Hard delete: source refs go in the same transaction (the owner is polymorphic); item_element cascades. */
export async function deleteItems(userId: string, ids: string[]): Promise<number> {
  if (ids.length === 0) return 0
  return db.transaction(async (tx) => {
    const own = await tx.select({ id: item.id }).from(item).where(and(inArray(item.id, ids), eq(item.userId, userId)))
    const own_ids = own.map((r) => r.id)
    await deleteSourceRefs(tx, "item", own_ids)
    if (own_ids.length > 0) await tx.delete(item).where(inArray(item.id, own_ids))
    return own_ids.length
  })
}

export async function retireItems(userId: string, ids: string[]): Promise<void> {
  if (ids.length === 0) return
  await db.update(item).set({ status: "retired" }).where(and(inArray(item.id, ids), eq(item.userId, userId), ne(item.status, "retired")))
}
