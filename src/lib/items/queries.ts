import "server-only"
import { and, asc, eq, inArray, sql } from "drizzle-orm"
import { db } from "@/db"
import { item, itemElement, knowledgeElement } from "@/db/schema"
import type { CognitiveLevel, ContentOrigin, ContentStatus, ItemKind } from "@/lib/model"
import { COGNITIVE_LEVELS, CONTENT_STATUSES, ITEM_KINDS } from "@/lib/model"
import { itemsByIds, sourcesOfItems, type StoredItem } from "./store"
import type { ItemMeta, ItemValidationRecord } from "./types"

/**
 * Read API of the item package, for the session UI and the topic map. Every
 * function takes the user id and returns nothing of other users.
 *
 * "Playable" is the one rule that decides what a learner may practise: the item
 * is `ready` and, when it was generated, carries a passed validation record
 * (concept 9.4: no generated object is visible without a source and a passed
 * validation). Drafts and failed items are only returned when asked for with
 * `include`, so the UI can show why an item did not make it.
 */

export type ItemSourceLabel = {
  chunkId: string | null
  materialId: string | null
  materialName: string | null
  /** Ready-to-render locator ("slide 12"), the snapshot taken when the item was made. */
  locator: string | null
}

export type ValidationSummary = {
  passed: boolean
  /** The grounding check did not run for this item (or its element is unverified). */
  unverified: boolean
  failedStage: string | null
  reason: string | null
  repairs: number
  /** Names of the stages that passed. */
  passedChecks: string[]
}

export type ItemView = {
  id: string
  kind: ItemKind
  level: CognitiveLevel
  status: ContentStatus
  origin: ContentOrigin
  payload: unknown
  elementIds: string[]
  sources: ItemSourceLabel[]
  validation: ValidationSummary | null
  /** `ready` and validated: the only items a session may serve. */
  playable: boolean
  edited: boolean
  /** The item F12 adapted this one from. */
  variantOf: string | null
  promptVersion: string | null
  meta: ItemMeta | null
}

export type ItemFilter = {
  kind?: ItemKind
  level?: CognitiveLevel
  /** Default: playable items only. `include` adds statuses (drafts and failed ones carry their reason). */
  include?: ContentStatus[]
}

export function summarizeValidation(v: ItemValidationRecord | null): ValidationSummary | null {
  if (!v) return null
  return {
    passed: v.passed === true,
    unverified: v.unverified === true,
    failedStage: v.failedStage ?? null,
    reason: v.reason ?? null,
    repairs: v.repairs ?? 0,
    passedChecks: (v.checks ?? []).filter((c) => c.ok).map((c) => c.check),
  }
}

/** The playable rule (pure). Legacy, Anki and hand-written items need no validation record. */
export function isPlayable(i: Pick<StoredItem, "status" | "origin" | "validation">): boolean {
  if (i.status !== "ready") return false
  if (i.origin === "generated" || i.origin === "original_exam") return i.validation?.passed === true
  return true
}

function view(s: StoredItem, sources: ItemSourceLabel[]): ItemView {
  const meta = ((s.payload as { meta?: ItemMeta } | null)?.meta ?? null) as ItemMeta | null
  return {
    id: s.id,
    kind: s.kind,
    level: s.level,
    status: s.status,
    origin: s.origin,
    payload: s.payload,
    elementIds: s.elementIds,
    sources,
    validation: summarizeValidation(s.validation),
    playable: isPlayable(s),
    edited: meta?.edited === true,
    variantOf: meta?.variantOf ?? s.parentItemId ?? null,
    promptVersion: s.promptVersion,
    meta,
  }
}

async function views(userId: string, stored: StoredItem[], filter: ItemFilter): Promise<ItemView[]> {
  const include = new Set(filter.include ?? [])
  const kept = stored.filter(
    (s) =>
      (!filter.kind || s.kind === filter.kind) &&
      (!filter.level || s.level === filter.level) &&
      (isPlayable(s) || (include.has(s.status) && s.status !== "ready") || (include.has("ready") && s.status === "ready"))
  )
  const sources = await sourcesOfItems(userId, kept.map((s) => s.id))
  return kept.map((s) =>
    view(
      s,
      (sources.get(s.id) ?? []).map((r) => ({ chunkId: r.chunkId, materialId: r.materialId, materialName: r.materialName, locator: r.locator?.label ?? null }))
    )
  )
}

async function itemIdsOfElements(userId: string, elementIds: string[]): Promise<string[]> {
  if (elementIds.length === 0) return []
  const rows = await db
    .selectDistinct({ id: itemElement.itemId })
    .from(itemElement)
    .innerJoin(item, eq(itemElement.itemId, item.id))
    .where(and(inArray(itemElement.knowledgeElementId, elementIds), eq(item.userId, userId)))
  return rows.map((r) => r.id).filter((id): id is string => Boolean(id))
}

/** Items of a topic (through its elements), oldest first. Foreign topics are empty. */
export async function getTopicItems(userId: string, topicId: string, filter: ItemFilter = {}): Promise<ItemView[]> {
  const els = await db
    .select({ id: knowledgeElement.id })
    .from(knowledgeElement)
    .where(and(eq(knowledgeElement.topicId, topicId), eq(knowledgeElement.userId, userId)))
  return views(userId, await itemsByIds(userId, await itemIdsOfElements(userId, els.map((e) => e.id))), filter)
}

/** Items that practise one knowledge element. */
export async function getElementItems(userId: string, elementId: string, filter: ItemFilter = {}): Promise<ItemView[]> {
  return views(userId, await itemsByIds(userId, await itemIdsOfElements(userId, [elementId])), filter)
}

/** Items of a deck or a quiz grouping (legacy and migrated items live there). */
export async function getGroupItems(userId: string, group: { deckId: string } | { quizId: string }, filter: ItemFilter = {}): Promise<ItemView[]> {
  const rows = await db
    .select({ id: item.id })
    .from(item)
    .where(and(eq(item.userId, userId), "deckId" in group ? eq(item.deckId, group.deckId) : eq(item.quizId, group.quizId)))
    .orderBy(asc(item.sortOrder), asc(item.createdAt))
  return views(userId, await itemsByIds(userId, rows.map((r) => r.id)), filter)
}

/** One item with its sources and validation summary; null for unknown or foreign ids. */
export async function getItem(userId: string, itemId: string): Promise<ItemView | null> {
  const [s] = await itemsByIds(userId, [itemId])
  if (!s) return null
  return (await views(userId, [s], { include: [...CONTENT_STATUSES] }))[0] ?? null
}

// ---- Counts for the topic map -------------------------------------------------------------------

export type ItemCounts = {
  total: number
  /** Playable items by kind and level; the numbers the topic map shows. */
  playable: { byKind: Record<ItemKind, number>; byLevel: Record<CognitiveLevel, number>; total: number }
  byStatus: Record<ContentStatus, number>
  /** Every non-zero combination, for detailed views. */
  cells: { kind: ItemKind; level: CognitiveLevel; status: ContentStatus; count: number }[]
}

const emptyCounts = (): ItemCounts => ({
  total: 0,
  playable: {
    byKind: Object.fromEntries(ITEM_KINDS.map((k) => [k, 0])) as Record<ItemKind, number>,
    byLevel: Object.fromEntries(COGNITIVE_LEVELS.map((l) => [l, 0])) as Record<CognitiveLevel, number>,
    total: 0,
  },
  byStatus: Object.fromEntries(CONTENT_STATUSES.map((s) => [s, 0])) as Record<ContentStatus, number>,
  cells: [],
})

/**
 * Item counts per topic of a course by kind, level and status. An item linked to
 * elements of two topics counts in both. `playable` applies the playable rule in
 * SQL (generated items need a passed record).
 */
export async function getItemCountsByTopic(userId: string, moduleId: string): Promise<Record<string, ItemCounts>> {
  const rows = (await db.execute(sql`
    SELECT ke.topic_id AS topic_id, i.kind, i.level, i.status,
           (i.status = 'ready' AND (i.origin NOT IN ('generated', 'original_exam') OR (i.validation->>'passed') = 'true')) AS playable,
           count(DISTINCT i.id)::int AS n
    FROM item i
    JOIN item_element ie ON ie.item_id = i.id
    JOIN knowledge_element ke ON ke.id = ie.knowledge_element_id
    WHERE i.user_id = ${userId} AND ke.user_id = ${userId} AND ke.module_id = ${moduleId} AND ke.topic_id IS NOT NULL
    GROUP BY ke.topic_id, i.kind, i.level, i.status, playable
  `)) as unknown as { topic_id: string; kind: ItemKind; level: CognitiveLevel; status: ContentStatus; playable: boolean; n: number }[]
  const out: Record<string, ItemCounts> = {}
  for (const r of rows) {
    const c = (out[r.topic_id] ??= emptyCounts())
    c.total += r.n
    c.byStatus[r.status] += r.n
    c.cells.push({ kind: r.kind, level: r.level, status: r.status, count: r.n })
    if (r.playable) {
      c.playable.total += r.n
      c.playable.byKind[r.kind] += r.n
      c.playable.byLevel[r.level] += r.n
    }
  }
  return out
}

/** Counts of one topic (zeros for a topic without items or a foreign topic). */
export async function getTopicItemCounts(userId: string, topicId: string): Promise<ItemCounts> {
  const row = await db.query.outlineTopic.findFirst({
    where: (t, { and, eq }) => and(eq(t.id, topicId), eq(t.userId, userId)),
    columns: { moduleId: true },
  })
  if (!row) return emptyCounts()
  return (await getItemCountsByTopic(userId, row.moduleId))[topicId] ?? emptyCounts()
}
