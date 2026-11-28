import "server-only"
import { and, asc, eq, inArray, isNull, ne, sql } from "drizzle-orm"
import { db } from "@/db"
import {
  knowledgeElement,
  material,
  materialChunk,
  moduleOutline,
  outlineTopic,
  sourceRef,
  topicChunk,
} from "@/db/schema"
import type {
  ChunkLocator,
  ContentOrigin,
  ContentStatus,
  KnowledgeElementDetails,
  KnowledgeType,
  TopicEditField,
  TopicLearnerState,
  TopicStatus,
} from "@/lib/model"

/**
 * Read API for the UI packages: the topic map of a course and the detail of a
 * topic. Every function takes the user id and returns nothing of other users.
 */

export type SourceLabel = {
  materialId: string | null
  materialName: string | null
  /** Ready-to-render position ("slide 12", "pp. 4-5", "12:30"); null when unknown. */
  locator: string | null
}

export type TopicSources = {
  materialId: string
  materialName: string
  /** Distinct locator labels of the topic's chunks in this material, in reading order (capped). */
  locators: string[]
  chunkCount: number
}

export type TopicMapTopic = {
  id: string
  parentId: string | null
  title: string
  summary: string | null
  position: number
  weight: number
  /** `thin` = not enough material to learn it from (F02 asks for more instead of inventing content). */
  status: TopicStatus
  thin: boolean
  learnerState: TopicLearnerState
  /** The learner changed these attributes; a rebuild keeps them. */
  edited: TopicEditField[]
  /** Topic ids to learn first. */
  prerequisites: string[]
  /** Minutes (F02's volume-based estimate until F19 refines it); null = not estimated. */
  effort: { learn: number | null; consolidate: number | null; simulate: number | null }
  elements: {
    /** `ready` elements only. */
    total: number
    byType: Partial<Record<KnowledgeType, number>>
    /** Ready elements whose grounding check did not run. */
    unverified: number
    /** Elements still waiting for validation (never visible to the learner). */
    drafts: number
  }
  chunkCount: number
  sources: TopicSources[]
  /**
   * PLACEHOLDER for the scheduling package: readiness (0..1) is computed from
   * memory states and gradings, not stored here. Always null from this package.
   */
  readinessPlaceholder: null
}

export type TopicMap = {
  moduleId: string
  version: number
  /** State of the outline row: idle, building, ready or failed. */
  outlineStatus: string
  topics: TopicMapTopic[]
  thinCount: number
}

const MAX_LOCATORS_PER_MATERIAL = 12

type ChunkInfo = { materialId: string; materialName: string; locator: ChunkLocator | null; chunkIndex: number }

/** Topics of a course in the learner's order, with counts and sources. Deleted and merged-away topics are not listed. */
export async function getTopicMap(userId: string, moduleId: string): Promise<TopicMap> {
  const state = await db.query.moduleOutline.findFirst({
    where: and(eq(moduleOutline.moduleId, moduleId), eq(moduleOutline.userId, userId)),
  })
  const rows = await db
    .select()
    .from(outlineTopic)
    .where(
      and(
        eq(outlineTopic.moduleId, moduleId),
        eq(outlineTopic.userId, userId),
        ne(outlineTopic.learnerState, "deleted"),
        isNull(outlineTopic.mergedIntoId)
      )
    )
    .orderBy(asc(outlineTopic.sortOrder), asc(outlineTopic.createdAt))
  const ids = rows.map((r) => r.id)

  const counts = ids.length
    ? await db
        .select({
          topicId: knowledgeElement.topicId,
          type: knowledgeElement.type,
          status: knowledgeElement.status,
          n: sql<number>`count(*)::int`,
          unverified: sql<number>`count(*) FILTER (WHERE ${knowledgeElement.details}->>'verification' = 'unverified')::int`,
        })
        .from(knowledgeElement)
        .where(and(inArray(knowledgeElement.topicId, ids), inArray(knowledgeElement.status, ["ready", "draft"])))
        .groupBy(knowledgeElement.topicId, knowledgeElement.type, knowledgeElement.status)
    : []

  const links = ids.length
    ? await db
        .select({
          topicId: topicChunk.topicId,
          position: topicChunk.position,
          materialId: material.id,
          materialName: material.name,
          locator: materialChunk.locator,
          chunkIndex: materialChunk.chunkIndex,
        })
        .from(topicChunk)
        .innerJoin(materialChunk, eq(topicChunk.chunkId, materialChunk.id))
        .innerJoin(material, eq(materialChunk.materialId, material.id))
        .where(inArray(topicChunk.topicId, ids))
        .orderBy(asc(topicChunk.topicId), asc(topicChunk.position))
    : []
  const chunksByTopic = new Map<string, ChunkInfo[]>()
  for (const l of links) {
    const list = chunksByTopic.get(l.topicId) ?? []
    list.push({ materialId: l.materialId, materialName: l.materialName, locator: l.locator, chunkIndex: l.chunkIndex })
    chunksByTopic.set(l.topicId, list)
  }

  const topics: TopicMapTopic[] = rows.map((r) => {
    const mine = counts.filter((c) => c.topicId === r.id)
    const byType: Partial<Record<KnowledgeType, number>> = {}
    let total = 0
    let unverified = 0
    let drafts = 0
    for (const c of mine) {
      if (c.status === "ready") {
        byType[c.type] = (byType[c.type] ?? 0) + c.n
        total += c.n
        unverified += c.unverified
      } else drafts += c.n
    }
    const chunks = chunksByTopic.get(r.id) ?? []
    return {
      id: r.id,
      parentId: r.parentId,
      title: r.title,
      summary: r.summary,
      position: r.sortOrder,
      weight: r.weight,
      status: r.status,
      thin: r.status === "thin",
      learnerState: r.learnerState,
      edited: r.edited,
      prerequisites: r.prerequisites,
      effort: { learn: r.effortLearnMin, consolidate: r.effortConsolidateMin, simulate: r.effortSimulateMin },
      elements: { total, byType, unverified, drafts },
      chunkCount: chunks.length,
      sources: summariseSources(chunks),
      readinessPlaceholder: null,
    }
  })
  return {
    moduleId,
    version: state?.version ?? 0,
    outlineStatus: state?.status ?? "idle",
    topics,
    thinCount: topics.filter((t) => t.thin).length,
  }
}

function summariseSources(chunks: ChunkInfo[]): TopicSources[] {
  const byMaterial = new Map<string, TopicSources>()
  for (const c of chunks) {
    let entry = byMaterial.get(c.materialId)
    if (!entry) {
      entry = { materialId: c.materialId, materialName: c.materialName, locators: [], chunkCount: 0 }
      byMaterial.set(c.materialId, entry)
    }
    entry.chunkCount++
    const label = c.locator?.label
    if (label && !entry.locators.includes(label) && entry.locators.length < MAX_LOCATORS_PER_MATERIAL) {
      entry.locators.push(label)
    }
  }
  return [...byMaterial.values()]
}

export type ElementSource = SourceLabel & { chunkId: string | null; quote: string | null }

export type TopicElement = {
  id: string
  type: KnowledgeType
  title: string
  statement: string
  details: KnowledgeElementDetails
  /** Element ids that should come first. */
  prerequisites: string[]
  difficulty: number | null
  status: ContentStatus
  origin: ContentOrigin
  /** False when the grounding check did not run for this element. */
  verified: boolean
  sources: ElementSource[]
}

export type TopicDetail = {
  topic: TopicMapTopic
  /** Ready elements in a stable order (type, then title). */
  elements: TopicElement[]
  prerequisiteTopics: { id: string; title: string }[]
}

/** The topic with its ready elements and their sources; null for unknown or foreign topics. */
export async function getTopicDetail(userId: string, topicId: string): Promise<TopicDetail | null> {
  const topicRow = await db.query.outlineTopic.findFirst({
    where: and(eq(outlineTopic.id, topicId), eq(outlineTopic.userId, userId)),
  })
  if (!topicRow || topicRow.learnerState === "deleted" || topicRow.mergedIntoId) return null
  const map = await getTopicMap(userId, topicRow.moduleId)
  const topic = map.topics.find((t) => t.id === topicId)
  if (!topic) return null

  const elements = await db
    .select()
    .from(knowledgeElement)
    .where(
      and(
        eq(knowledgeElement.topicId, topicId),
        eq(knowledgeElement.userId, userId),
        eq(knowledgeElement.status, "ready")
      )
    )
    .orderBy(asc(knowledgeElement.type), asc(knowledgeElement.title))
  const refs = elements.length
    ? await db
        .select()
        .from(sourceRef)
        .where(
          and(
            eq(sourceRef.ownerType, "knowledge_element"),
            inArray(
              sourceRef.ownerId,
              elements.map((e) => e.id)
            )
          )
        )
        .orderBy(asc(sourceRef.createdAt))
    : []
  const refsByOwner = new Map<string, ElementSource[]>()
  for (const r of refs) {
    const list = refsByOwner.get(r.ownerId) ?? []
    list.push({
      chunkId: r.chunkId,
      materialId: r.materialId,
      materialName: r.materialName,
      // The snapshot label: still right after the chunk or material is gone.
      locator: r.locator?.label ?? null,
      quote: r.quote,
    })
    refsByOwner.set(r.ownerId, list)
  }
  const titles = new Map(map.topics.map((t) => [t.id, t.title]))
  return {
    topic,
    elements: elements.map((e) => ({
      id: e.id,
      type: e.type,
      title: e.title,
      statement: e.statement,
      details: e.details,
      prerequisites: e.prerequisites,
      difficulty: e.difficulty,
      status: e.status,
      origin: e.origin,
      verified: (e.details as { verification?: string }).verification !== "unverified",
      sources: refsByOwner.get(e.id) ?? [],
    })),
    prerequisiteTopics: topic.prerequisites
      .filter((id) => titles.has(id))
      .map((id) => ({ id, title: titles.get(id)! })),
  }
}

/** True when the topic exists, is the user's and belongs to that course. */
export async function topicBelongsToModule(userId: string, topicId: string, moduleId: string): Promise<boolean> {
  const row = await db.query.outlineTopic.findFirst({
    where: and(eq(outlineTopic.id, topicId), eq(outlineTopic.userId, userId), eq(outlineTopic.moduleId, moduleId)),
    columns: { id: true },
  })
  return Boolean(row)
}
