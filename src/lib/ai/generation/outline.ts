import "server-only"
import { GEN_PARAMS } from "@/lib/ai/params"
import { createHash } from "node:crypto"
import { generateObject } from "ai"
import { and, asc, eq, inArray, isNotNull, isNull, or, sql } from "drizzle-orm"
import { z } from "zod"
import { db } from "@/db"
import { knowledgeElement, material, moduleOutline, outlineTopic, topicChunk } from "@/db/schema"
import { getLanguageModel, resolveModelForUser } from "@/lib/ai/registry"
import { runAi } from "@/lib/ai/run"
import { normalizeTitleKey as normalizeTitle } from "@/lib/knowledge/text"
import type { TopicStatus } from "@/lib/model"

export type OutlineTopic = {
  id: string
  title: string
  summary: string | null
  sourceMaterialIds: string[]
  weight: number
}

/** Materials whose text is extracted — the basis of the outline + fingerprint. */
type MaterialMap = { id: string; name: string; map: string; contentHash: string | null }

const MAX_MATERIALS = 300
const MAP_CHARS = 2000

const topicSchema = z.object({
  topics: z
    .array(
      z.object({
        title: z.string().describe("Concise topic title"),
        summary: z.string().describe("1-3 sentences on what this topic covers"),
        sourceMaterials: z
          .array(z.string())
          .describe("Which material tags (e.g. M1, M3) cover this topic"),
        weight: z.number().int().min(1).max(10).describe("Importance / share of the corpus, 1-10"),
      })
    )
    .max(120),
})

async function loadMaterials(userId: string, moduleId: string): Promise<MaterialMap[]> {
  // Filter and truncate in SQL. textContent holds up to 200k characters per
  // material, so selecting it in full for every row of a large module pulled
  // tens of megabytes into the heap just to slice MAP_CHARS off each one — and
  // the kind/limit filters used to run in JS, after the transfer.
  const rows = await db
    .select({
      id: material.id,
      name: material.name,
      contentHash: material.contentHash,
      summaryPreview: sql<string | null>`left(${material.summary}, ${MAP_CHARS})`,
      textPreview: sql<string | null>`left(${material.textContent}, ${MAP_CHARS})`,
    })
    .from(material)
    .where(
      and(
        eq(material.userId, userId),
        eq(material.moduleId, moduleId),
        eq(material.kind, "file"),
        or(isNotNull(material.summary), isNotNull(material.textContent))
      )
    )
    .limit(MAX_MATERIALS)

  return rows
    .filter((r) => r.summaryPreview || r.textPreview)
    .map((r) => ({
      id: r.id,
      name: r.name,
      contentHash: r.contentHash,
      map: r.summaryPreview ?? r.textPreview ?? "",
    }))
}

/** Stable hash over the module's extracted materials (id + content hash). */
function fingerprintOf(materials: MaterialMap[]): string {
  const parts = materials
    .map((m) => `${m.id}:${m.contentHash ?? ""}`)
    .sort()
    .join("|")
  return createHash("sha256").update(parts).digest("hex")
}

/** Fingerprint of the module's extracted materials (what the outline was built from). */
export async function outlineFingerprint(userId: string, moduleId: string): Promise<string> {
  return fingerprintOf(await loadMaterials(userId, moduleId))
}

/**
 * The module's current topics, in the learner's order. Topics the learner deleted
 * or merged away, and topics marked "not relevant", are not part of what generation
 * and planning work on; `getTopicMap` (src/lib/knowledge/queries.ts) shows them all.
 */
export async function getModuleTopics(moduleId: string): Promise<OutlineTopic[]> {
  const state = await db.query.moduleOutline.findFirst({
    where: eq(moduleOutline.moduleId, moduleId),
  })
  if (!state) return []
  const rows = await db.query.outlineTopic.findMany({
    where: and(
      eq(outlineTopic.moduleId, moduleId),
      eq(outlineTopic.version, state.version),
      eq(outlineTopic.learnerState, "active"),
      isNull(outlineTopic.mergedIntoId)
    ),
    orderBy: [asc(outlineTopic.sortOrder)],
  })
  return rows.map((r) => ({
    id: r.id,
    title: r.title,
    summary: r.summary,
    sourceMaterialIds: r.sourceMaterialIds,
    weight: r.weight,
  }))
}

/**
 * A topic as the builders (F02, or the 1.x summary outline) hand it to
 * `saveOutline`. `key` is only a handle for parent and prerequisite references
 * inside one save.
 */
export type OutlineSaveTopic = {
  key: string
  title: string
  summary: string | null
  weight: number
  parentKey?: string | null
  prerequisiteKeys?: string[]
  sourceMaterialIds: string[]
  /** Chunk ids the topic relies on, in reading order. Only used in `map` mode. */
  chunkIds?: string[]
  status?: TopicStatus
  effort?: { learn: number; consolidate: number; simulate: number }
}

export type SaveOutlineResult = {
  /** The topics of the new version in order (not tombstones), with the builder key they came from. */
  topics: { id: string; key: string | null; title: string }[]
  keyToId: Map<string, string | null>
  version: number
  carried: number
  created: number
  /** Not produced this time but kept because they have elements or learner edits. */
  retained: number
  removed: number
  /** Builder topics folded into a topic the learner had merged them into. */
  mergedAway: number
  /** Builder topics the learner had deleted, left out again. */
  skippedDeleted: number
}

type PrevTopic = typeof outlineTopic.$inferSelect

/**
 * Persists a topic map as the module's next outline version.
 *
 * - Topic identity: a builder topic is matched to an existing one by the
 *   normalised title, either as it stands (`title_key`) or as the builder first
 *   produced it (`origin_key`, which survives a learner rename). A match keeps the
 *   row and its id, so knowledge elements, memory states and learner edits hang on
 *   across rebuilds; only unmatched builder topics are created.
 * - Learner edits survive: an edited title/summary/parent/order is kept, a deleted
 *   topic stays deleted (tombstone), a merge keeps redirecting, "not relevant"
 *   stays. A topic the builder no longer produces is removed only when it has no
 *   knowledge elements and no learner edits; otherwise it stays, marked `thin`
 *   with no chunks, so nothing the learner built on is orphaned.
 * - `map` mode (F02) rewrites prerequisites, chunk links, effort and status on
 *   every rebuild. `legacy` mode (the 1.x summary outline) leaves those alone.
 *
 * Everything happens in one transaction, serialised per module by a row lock.
 */
export async function saveOutline(args: {
  userId: string
  moduleId: string
  topics: OutlineSaveTopic[]
  fingerprint: string
  mode: "map" | "legacy"
}): Promise<SaveOutlineResult> {
  const { userId, moduleId } = args
  const mapMode = args.mode === "map"
  return db.transaction(async (tx) => {
    await tx
      .insert(moduleOutline)
      .values({ moduleId, userId, version: 0, status: "building" })
      .onConflictDoNothing()
    const [state] = await tx
      .select()
      .from(moduleOutline)
      .where(eq(moduleOutline.moduleId, moduleId))
      .for("update")
    const nextVersion = (state?.version ?? 0) + 1

    const prev = await tx.select().from(outlineTopic).where(eq(outlineTopic.moduleId, moduleId))
    const prevById = new Map(prev.map((p) => [p.id, p]))
    const usable = (p: PrevTopic) => p.learnerState !== "deleted" && !p.mergedIntoId
    const byKey = new Map<string, PrevTopic[]>()
    for (const p of [...prev].sort((a, b) => Number(usable(b)) - Number(usable(a)))) {
      for (const key of new Set([p.titleKey, p.originKey].filter((k): k is string => Boolean(k)))) {
        byKey.set(key, [...(byKey.get(key) ?? []), p])
      }
    }

    type Entry =
      | { kind: "carry"; draft: OutlineSaveTopic; titleKey: string; prev: PrevTopic }
      | { kind: "new"; draft: OutlineSaveTopic; titleKey: string; id: string }
    const entries: Entry[] = []
    const keyToId = new Map<string, string | null>()
    const usedPrev = new Set<string>()
    const extraChunks = new Map<string, string[]>()
    let mergedAway = 0
    let skippedDeleted = 0

    const resolveMergeTarget = (p: PrevTopic): string | null => {
      let cur: PrevTopic | undefined = p
      for (let i = 0; i < 10 && cur?.mergedIntoId; i++) cur = prevById.get(cur.mergedIntoId)
      return cur && usable(cur) ? cur.id : null
    }

    for (const draft of args.topics) {
      const titleKey = normalizeTitle(draft.title)
      const candidate = (byKey.get(titleKey) ?? []).find((p) => !usedPrev.has(p.id))
      if (candidate) {
        usedPrev.add(candidate.id)
        if (candidate.mergedIntoId) {
          const target = resolveMergeTarget(candidate)
          keyToId.set(draft.key, target)
          if (target) {
            mergedAway++
            extraChunks.set(target, [...(extraChunks.get(target) ?? []), ...(draft.chunkIds ?? [])])
          } else skippedDeleted++
        } else if (candidate.learnerState === "deleted") {
          keyToId.set(draft.key, null)
          skippedDeleted++
        } else {
          keyToId.set(draft.key, candidate.id)
          entries.push({ kind: "carry", draft, titleKey, prev: candidate })
        }
        continue
      }
      const id = crypto.randomUUID()
      keyToId.set(draft.key, id)
      entries.push({ kind: "new", draft, titleKey, id })
    }

    // Order: the builder's order, unless the learner has reordered carried topics.
    const entryId = (e: Entry) => (e.kind === "carry" ? e.prev.id : e.id)
    const learnerOrdered = entries.some((e) => e.kind === "carry" && e.prev.edited.includes("order"))
    let sequence: string[]
    if (!learnerOrdered) sequence = entries.map(entryId)
    else {
      sequence = entries
        .filter((e): e is Extract<Entry, { kind: "carry" }> => e.kind === "carry")
        .sort((a, b) => a.prev.sortOrder - b.prev.sortOrder)
        .map((e) => e.prev.id)
      let anchor: string | null = null
      for (const e of entries) {
        if (e.kind === "carry") {
          anchor = e.prev.id
          continue
        }
        sequence.splice(anchor ? sequence.indexOf(anchor) + 1 : 0, 0, e.id)
        anchor = e.id
      }
    }
    const position = new Map(sequence.map((id, i) => [id, i]))

    // Topics not produced this time.
    const unmatched = prev.filter((p) => !usedPrev.has(p.id))
    const withElements = new Set(
      unmatched.length
        ? (
            await tx
              .selectDistinct({ topicId: knowledgeElement.topicId })
              .from(knowledgeElement)
              .where(
                inArray(
                  knowledgeElement.topicId,
                  unmatched.map((p) => p.id)
                )
              )
          ).map((r) => r.topicId)
        : []
    )
    const tombstones = unmatched.filter((p) => !usable(p))
    const retained = unmatched.filter(
      (p) => usable(p) && (p.edited.length > 0 || p.learnerState !== "active" || withElements.has(p.id))
    )
    const removed = unmatched.filter((p) => usable(p) && !retained.includes(p))

    // Parents that survive this save.
    const alive = new Set<string>([...sequence, ...retained.map((p) => p.id)])
    const toId = (key: string | null | undefined): string | null =>
      key ? (keyToId.get(key) ?? null) : null

    const toInsert: (typeof outlineTopic.$inferInsert)[] = []
    for (const e of entries) {
      const d = e.draft
      const id = entryId(e)
      const title = d.title.slice(0, 300)
      const summary = d.summary ? d.summary.slice(0, 2000) : null
      const prerequisites = [...new Set((d.prerequisiteKeys ?? []).map(toId))].filter(
        (pid): pid is string => Boolean(pid) && pid !== id
      )
      const effort = d.effort
      if (e.kind === "new") {
        toInsert.push({
          id,
          moduleId,
          userId,
          version: nextVersion,
          title,
          titleKey: e.titleKey,
          originKey: e.titleKey,
          summary,
          sourceMaterialIds: d.sourceMaterialIds,
          weight: d.weight,
          sortOrder: position.get(id) ?? 0,
          prerequisites: mapMode ? prerequisites : [],
          effortLearnMin: mapMode ? (effort?.learn ?? null) : null,
          effortConsolidateMin: mapMode ? (effort?.consolidate ?? null) : null,
          effortSimulateMin: mapMode ? (effort?.simulate ?? null) : null,
          status: d.status ?? "ok",
        })
        continue
      }
      const p = e.prev
      const keepTitle = p.edited.includes("title")
      await tx
        .update(outlineTopic)
        .set({
          version: nextVersion,
          title: keepTitle ? p.title : title,
          titleKey: keepTitle ? p.titleKey : e.titleKey,
          originKey: keepTitle ? (p.originKey ?? e.titleKey) : e.titleKey,
          summary: p.edited.includes("summary") ? p.summary : summary,
          sourceMaterialIds: d.sourceMaterialIds,
          weight: d.weight,
          sortOrder: position.get(p.id) ?? p.sortOrder,
          ...(mapMode
            ? {
                prerequisites,
                effortLearnMin: effort?.learn ?? null,
                effortConsolidateMin: effort?.consolidate ?? null,
                effortSimulateMin: effort?.simulate ?? null,
                status: d.status ?? ("ok" as const),
              }
            : {}),
        })
        .where(eq(outlineTopic.id, p.id))
    }
    // New rows first without parents (a parent may come later in the list), then link.
    if (toInsert.length > 0) await tx.insert(outlineTopic).values(toInsert)
    for (const e of entries) {
      const id = entryId(e)
      const keepParent = e.kind === "carry" && e.prev.edited.includes("parent")
      const parentId = keepParent ? e.prev.parentId : toId(e.draft.parentKey)
      await tx
        .update(outlineTopic)
        .set({ parentId: parentId && parentId !== id && alive.has(parentId) ? parentId : null })
        .where(eq(outlineTopic.id, id))
    }

    if (mapMode) {
      const writeLinks = async (topicId: string, chunkIds: string[]) => {
        await tx.delete(topicChunk).where(eq(topicChunk.topicId, topicId))
        const unique = [...new Set(chunkIds)]
        for (let i = 0; i < unique.length; i += 500) {
          await tx
            .insert(topicChunk)
            .values(unique.slice(i, i + 500).map((chunkId, j) => ({ topicId, chunkId, position: i + j })))
            .onConflictDoNothing()
        }
      }
      for (const e of entries) {
        const id = entryId(e)
        await writeLinks(id, [...(e.draft.chunkIds ?? []), ...(extraChunks.get(id) ?? [])])
      }
      // A merge target the builder did not produce this time keeps its links and gains the merged ones.
      for (const [target, ids] of extraChunks) {
        if (entries.some((e) => entryId(e) === target) || ids.length === 0) continue
        await tx
          .insert(topicChunk)
          .values([...new Set(ids)].map((chunkId) => ({ topicId: target, chunkId })))
          .onConflictDoNothing()
      }
    }

    // Kept without material: thin, no chunk links (map mode, where links are rewritten).
    for (const p of retained) {
      await tx
        .update(outlineTopic)
        .set({ version: nextVersion, ...(mapMode ? { status: "thin" as const } : {}) })
        .where(eq(outlineTopic.id, p.id))
      if (mapMode) await tx.delete(topicChunk).where(eq(topicChunk.topicId, p.id))
    }
    if (tombstones.length > 0) {
      await tx
        .update(outlineTopic)
        .set({ version: nextVersion })
        .where(
          inArray(
            outlineTopic.id,
            tombstones.map((p) => p.id)
          )
        )
    }
    if (removed.length > 0) {
      const ids = removed.map((p) => p.id)
      // A cascade on parent_id would take surviving children with it.
      await tx.update(outlineTopic).set({ parentId: null }).where(inArray(outlineTopic.parentId, ids))
      await tx.delete(outlineTopic).where(inArray(outlineTopic.id, ids))
    }

    await tx
      .update(moduleOutline)
      .set({
        version: nextVersion,
        fingerprint: args.fingerprint,
        status: "ready",
        topicCount: entries.length + retained.filter((p) => p.learnerState === "active").length,
        error: null,
      })
      .where(eq(moduleOutline.moduleId, moduleId))

    const titleById = new Map<string, string>()
    for (const e of entries) {
      titleById.set(
        entryId(e),
        e.kind === "carry" && e.prev.edited.includes("title") ? e.prev.title : e.draft.title
      )
    }
    const idToKey = new Map<string, string>()
    for (const [key, id] of keyToId) if (id && !idToKey.has(id)) idToKey.set(id, key)
    return {
      topics: sequence.map((id) => ({ id, key: idToKey.get(id) ?? null, title: titleById.get(id) ?? "" })),
      keyToId,
      version: nextVersion,
      carried: entries.filter((e) => e.kind === "carry").length,
      created: toInsert.length,
      retained: retained.length,
      removed: removed.length,
      mergedAway,
      skippedDeleted,
    }
  })
}

/**
 * Builds (or reuses) the module's topic outline from the materials' summaries —
 * the 1.x path used by coverage generation. The outline is only rebuilt when the
 * material fingerprint changed; on rebuild, topic ids are carried over for topics
 * whose (normalized) title is unchanged, so per-target coverage is preserved and
 * only genuinely new topics need generating. Topics built by F02 (chunk links,
 * prerequisites, effort) and the learner's edits are kept (see `saveOutline`).
 *
 * Returns the current topics, or an empty list when no model/materials are
 * available (callers degrade to the legacy top-k path).
 */
export async function buildModuleOutline(
  userId: string,
  moduleId: string,
  opts: { force?: boolean } = {}
): Promise<OutlineTopic[]> {
  const materials = await loadMaterials(userId, moduleId)
  const fingerprint = fingerprintOf(materials)

  const state = await db.query.moduleOutline.findFirst({
    where: eq(moduleOutline.moduleId, moduleId),
  })

  if (!opts.force && state && state.status === "ready" && state.fingerprint === fingerprint) {
    return getModuleTopics(moduleId)
  }
  if (materials.length === 0) return []

  const modelRef = await resolveModelForUser(userId)
  if (!modelRef) return state ? getModuleTopics(moduleId) : []
  const model = await getLanguageModel(modelRef, userId)

  await db
    .insert(moduleOutline)
    .values({ moduleId, userId, version: state?.version ?? 0, status: "building" })
    .onConflictDoUpdate({
      target: moduleOutline.moduleId,
      set: { status: "building" },
    })

  // Present materials with short tags (M1, M2, …) the model can echo reliably.
  const tagToId = new Map<string, string>()
  const catalog = materials
    .map((m, i) => {
      const tag = `M${i + 1}`
      tagToId.set(tag, m.id)
      return `[${tag}] ${m.name}\n${m.map}`
    })
    .join("\n\n---\n\n")

  let topics: z.infer<typeof topicSchema>["topics"]
  try {
    const { object } = await runAi(
      {
        userId,
        model: modelRef,
        feature: "outline",
        operation: "ai_summarize",
        moduleId,
        entityType: "module",
        entityId: moduleId,
        entityLabel: "Module outline",
      },
      () =>
        generateObject({
          ...GEN_PARAMS,
          model,
          schema: topicSchema,
          prompt: `You are building a complete study outline for one university course module from summaries of ALL its materials. Produce a de-duplicated, comprehensive list of topics such that generating flashcards/quiz questions per topic would cover the ENTIRE material — miss nothing, but do not duplicate topics. Use more topics for larger/broader corpora (roughly one topic per distinct concept area). For each topic give: a concise title, a 1-3 sentence summary of what it covers, the material tags that cover it (from the list), and a weight 1-10 for how much of the corpus it represents.\n\nMaterials:\n${catalog}`,
        })
    )
    topics = object.topics
  } catch (error) {
    await db
      .update(moduleOutline)
      .set({
        status: "failed",
        error: error instanceof Error ? error.message.slice(0, 500) : "failed",
      })
      .where(eq(moduleOutline.moduleId, moduleId))
    throw error
  }

  await saveOutline({
    userId,
    moduleId,
    fingerprint,
    mode: "legacy",
    topics: topics.map((t, i) => ({
      key: `t${i}`,
      title: t.title,
      summary: t.summary,
      weight: t.weight,
      sourceMaterialIds: t.sourceMaterials
        .map((tag) => tagToId.get(tag.trim()))
        .filter((id): id is string => Boolean(id)),
    })),
  })
  return getModuleTopics(moduleId)
}
