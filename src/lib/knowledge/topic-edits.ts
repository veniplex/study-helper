import "server-only"
import { and, asc, eq, isNull, ne, sql } from "drizzle-orm"
import { db } from "@/db"
import { knowledgeElement, outlineTopic, topicChunk } from "@/db/schema"
import type { TopicEditField } from "@/lib/model"
import { normalizeTitleKey } from "./text"

/**
 * Learner edits to the topic map (concept 8.2 `PATCH /topics/{id}`): rename,
 * edit the summary, re-parent, reorder, merge, mark as not relevant, delete and
 * restore. Every edit is stored so that a rebuild (`saveOutline`) keeps it:
 *
 * - renaming, summary, parent and order add a marker to `outline_topic.edited`
 *   (the topic id and all its elements stay),
 * - "not relevant" and "deleted" are `learner_state` (a deleted topic is a
 *   tombstone: F02 does not bring it back),
 * - a merge folds the source into the target (elements, chunks, children and
 *   prerequisite references move) and leaves a tombstone with `merged_into_id`.
 *
 * All functions take the user id and only touch that user's topics.
 */

export type TopicPatch = {
  title?: string
  summary?: string | null
  /** New parent topic (same course); null makes it a top-level topic. */
  parentId?: string | null
  /** New 0-based position among the course's topics. */
  position?: number
  /** false = "not relevant" (excluded from generation and the plan), true = relevant again. */
  relevant?: boolean
  /** true deletes (tombstone, its generated elements are retired), false restores. */
  deleted?: boolean
  /** Merge this topic into another one of the same course. */
  mergeInto?: string
}

export type TopicEditError = "not_found" | "invalid_title" | "invalid_parent" | "invalid_target" | "invalid_position" | "conflict"

export type TopicEditResult = { ok: true } | { ok: false; error: TopicEditError }

type TopicRow = typeof outlineTopic.$inferSelect

async function ownTopic(userId: string, topicId: string): Promise<TopicRow | null> {
  const row = await db.query.outlineTopic.findFirst({
    where: and(eq(outlineTopic.id, topicId), eq(outlineTopic.userId, userId)),
  })
  return row ?? null
}

function withMarker(edited: TopicEditField[], ...fields: TopicEditField[]): TopicEditField[] {
  return [...new Set([...edited, ...fields])]
}

/** Topics of the course the learner sees in the map, in order (tombstones excluded). */
async function visibleTopics(userId: string, moduleId: string) {
  return db
    .select()
    .from(outlineTopic)
    .where(
      and(
        eq(outlineTopic.userId, userId),
        eq(outlineTopic.moduleId, moduleId),
        ne(outlineTopic.learnerState, "deleted"),
        isNull(outlineTopic.mergedIntoId)
      )
    )
    .orderBy(asc(outlineTopic.sortOrder), asc(outlineTopic.createdAt))
}

/** True if `candidate` is `topic` itself or lies below it. */
function isDescendant(all: TopicRow[], topicId: string, candidate: string | null): boolean {
  const parent = new Map(all.map((t) => [t.id, t.parentId]))
  let cur = candidate
  for (let i = 0; cur && i < 100; i++) {
    if (cur === topicId) return true
    cur = parent.get(cur) ?? null
  }
  return false
}

export async function patchTopic(
  userId: string,
  topicId: string,
  patch: TopicPatch
): Promise<TopicEditResult> {
  const topic = await ownTopic(userId, topicId)
  if (!topic) return { ok: false, error: "not_found" }
  const visible = await visibleTopics(userId, topic.moduleId)

  // Restore first: the other edits then apply to a live topic.
  if (patch.deleted === false && topic.learnerState === "deleted" && !topic.mergedIntoId) {
    await db.update(outlineTopic).set({ learnerState: "active" }).where(eq(outlineTopic.id, topicId))
    return patchRest(userId, { ...topic, learnerState: "active" }, patch, visible)
  }
  if (topic.learnerState === "deleted" || topic.mergedIntoId) return { ok: false, error: "not_found" }
  return patchRest(userId, topic, patch, visible)
}

async function patchRest(
  userId: string,
  topic: TopicRow,
  patch: TopicPatch,
  visible: TopicRow[]
): Promise<TopicEditResult> {
  const set: Partial<typeof outlineTopic.$inferInsert> = {}
  let edited = topic.edited

  if (patch.title !== undefined) {
    const title = patch.title.trim().slice(0, 300)
    if (!title || !normalizeTitleKey(title)) return { ok: false, error: "invalid_title" }
    if (title !== topic.title) {
      set.title = title
      set.titleKey = normalizeTitleKey(title)
      // Keep the key the builder knew the topic by, so a rebuild still recognises it.
      if (!topic.originKey) set.originKey = topic.titleKey
      edited = withMarker(edited, "title")
    }
  }
  if (patch.summary !== undefined) {
    set.summary = patch.summary === null ? null : patch.summary.trim().slice(0, 2000)
    edited = withMarker(edited, "summary")
  }
  if (patch.parentId !== undefined) {
    if (patch.parentId !== null) {
      const parent = visible.find((t) => t.id === patch.parentId)
      if (!parent || isDescendant(visible, topic.id, patch.parentId)) return { ok: false, error: "invalid_parent" }
    }
    set.parentId = patch.parentId
    edited = withMarker(edited, "parent")
  }
  if (patch.relevant !== undefined) {
    set.learnerState = patch.relevant ? "active" : "not_relevant"
  }

  if (patch.mergeInto !== undefined) {
    const target = visible.find((t) => t.id === patch.mergeInto)
    if (!target || target.id === topic.id || target.moduleId !== topic.moduleId) {
      return { ok: false, error: "invalid_target" }
    }
    await mergeTopic(userId, topic, target)
    return { ok: true }
  }

  if (patch.deleted === true) {
    await db.transaction(async (tx) => {
      await tx.update(outlineTopic).set({ learnerState: "deleted", edited, parentId: null }).where(eq(outlineTopic.id, topic.id))
      await tx.update(outlineTopic).set({ parentId: null }).where(eq(outlineTopic.parentId, topic.id))
      // The topic's generated elements go away from the learner's view; memory states stay with them.
      await tx
        .update(knowledgeElement)
        .set({ status: "retired" })
        .where(
          and(
            eq(knowledgeElement.topicId, topic.id),
            eq(knowledgeElement.origin, "generated"),
            ne(knowledgeElement.status, "retired")
          )
        )
    })
    return { ok: true }
  }

  if (patch.position !== undefined) {
    if (!Number.isInteger(patch.position) || patch.position < 0 || patch.position >= visible.length) {
      return { ok: false, error: "invalid_position" }
    }
    const order = visible.map((t) => t.id).filter((id) => id !== topic.id)
    order.splice(patch.position, 0, topic.id)
    await applyOrder(visible, order)
    edited = withMarker(edited, "order")
  }

  if (Object.keys(set).length > 0 || edited !== topic.edited) {
    await db.update(outlineTopic).set({ ...set, edited }).where(eq(outlineTopic.id, topic.id))
  }
  return { ok: true }
}

async function applyOrder(visible: TopicRow[], order: string[]): Promise<void> {
  const byId = new Map(visible.map((t) => [t.id, t]))
  await db.transaction(async (tx) => {
    for (const [i, id] of order.entries()) {
      const row = byId.get(id)
      if (!row) continue
      const moved = row.sortOrder !== i
      if (!moved && !row.edited.includes("order")) continue
      await tx
        .update(outlineTopic)
        .set({ sortOrder: i, edited: moved ? withMarker(row.edited, "order") : row.edited })
        .where(eq(outlineTopic.id, id))
    }
  })
}

/** Sets the complete order of the course's topics (drag and drop in the map). */
export async function reorderTopics(
  userId: string,
  moduleId: string,
  orderedIds: string[]
): Promise<TopicEditResult> {
  const visible = await visibleTopics(userId, moduleId)
  const known = new Set(visible.map((t) => t.id))
  if (new Set(orderedIds).size !== orderedIds.length || orderedIds.some((id) => !known.has(id))) {
    return { ok: false, error: "invalid_position" }
  }
  // Topics not mentioned keep their relative order after the listed ones.
  const rest = visible.map((t) => t.id).filter((id) => !orderedIds.includes(id))
  await applyOrder(visible, [...orderedIds, ...rest])
  return { ok: true }
}

async function mergeTopic(userId: string, source: TopicRow, target: TopicRow): Promise<void> {
  await db.transaction(async (tx) => {
    // Elements of every origin move; the topic id is the only thing that changes.
    await tx
      .update(knowledgeElement)
      .set({ topicId: target.id })
      .where(and(eq(knowledgeElement.topicId, source.id), eq(knowledgeElement.userId, userId)))
    await tx.execute(sql`
      INSERT INTO topic_chunk (topic_id, chunk_id, position)
      SELECT ${target.id}, chunk_id, position + 100000 FROM topic_chunk WHERE topic_id = ${source.id}
      ON CONFLICT DO NOTHING`)
    await tx.delete(topicChunk).where(eq(topicChunk.topicId, source.id))
    // Re-number the target's links by (existing position, then merged ones) to keep reading order stable.
    await tx.execute(sql`
      UPDATE topic_chunk t SET position = r.rn FROM (
        SELECT chunk_id, row_number() OVER (ORDER BY position) - 1 AS rn FROM topic_chunk WHERE topic_id = ${target.id}
      ) r WHERE t.topic_id = ${target.id} AND t.chunk_id = r.chunk_id`)
    // Children of the source move under the target; if the target itself was a child of the
    // source, it takes the source's place under the source's parent.
    await tx
      .update(outlineTopic)
      .set({ parentId: target.id })
      .where(and(eq(outlineTopic.parentId, source.id), ne(outlineTopic.id, target.id)))
    if (target.parentId === source.id) {
      await tx.update(outlineTopic).set({ parentId: source.parentId }).where(eq(outlineTopic.id, target.id))
    }
    // Prerequisites that named the source now name the target.
    const holders = await tx
      .select({ id: outlineTopic.id, prerequisites: outlineTopic.prerequisites })
      .from(outlineTopic)
      .where(and(eq(outlineTopic.moduleId, source.moduleId), eq(outlineTopic.userId, userId)))
    for (const h of holders) {
      if (!h.prerequisites.includes(source.id)) continue
      const next = [...new Set(h.prerequisites.map((p) => (p === source.id ? target.id : p)))].filter((p) => p !== h.id)
      await tx.update(outlineTopic).set({ prerequisites: next }).where(eq(outlineTopic.id, h.id))
    }
    // The target now holds more material: F03 must run again for it. The source stays as a tombstone.
    await tx
      .update(outlineTopic)
      .set({
        elementsFingerprint: null,
        sourceMaterialIds: [...new Set([...target.sourceMaterialIds, ...source.sourceMaterialIds])],
      })
      .where(eq(outlineTopic.id, target.id))
    await tx
      .update(outlineTopic)
      .set({ learnerState: "deleted", mergedIntoId: target.id, parentId: null })
      .where(eq(outlineTopic.id, source.id))
  })
}
