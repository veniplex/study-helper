import type { TopicStatus } from "@/lib/model"
import { estimateEffort, THIN_TOPIC_WORDS, type Effort } from "./effort"
import { normalizeTitleKey, wordCount } from "./text"
import type { PromptChunk } from "./types"

/** What the model returns per topic (F02 schema), chunk references as prompt tags. */
export type RawTopic = {
  key: string
  title: string
  summary: string
  parentKey: string | null
  prerequisiteKeys: string[]
  weight: number
  chunks: string[]
  thin: boolean
}

/** A validated topic of the map, ready to be persisted by `saveOutline`. */
export type DraftTopic = {
  key: string
  title: string
  titleKey: string
  summary: string
  weight: number
  parentKey: string | null
  prerequisiteKeys: string[]
  /** Real chunk ids in reading order. */
  chunkIds: string[]
  materialIds: string[]
  status: TopicStatus
  effort: Effort
  words: number
}

export type FinalizedTopicMap = {
  topics: DraftTopic[]
  warnings: string[]
  /** Chunks no topic relies on. */
  uncoveredChunkIds: string[]
}

export const MAX_TOPICS = 200
const MAX_TITLE = 300
const MAX_SUMMARY = 2000

type Working = {
  key: string
  title: string
  titleKey: string
  summary: string
  weight: number
  parentKey: string | null
  prerequisiteKeys: string[]
  chunkIds: Set<string>
  thin: boolean
}

/**
 * Turns the model's topics into a clean map. It never invents anything: chunk
 * tags that do not exist are dropped, duplicates (same normalised title) are
 * merged, a topic with no chunk of its own and no children is dropped, cycles in
 * parents and prerequisites are cut, and `thin` is set from the model's flag OR
 * from how few words the topic's chunks hold.
 *
 * `order` maps real chunk ids to their reading position, so each topic's chunk
 * list is in the lecturer's order.
 */
export function finalizeTopicMap(
  raw: RawTopic[],
  chunksByTag: Map<string, PromptChunk>,
  order: Map<string, number>
): FinalizedTopicMap {
  const warnings: string[] = []

  // 1. Resolve chunk tags, merge duplicate titles.
  const byTitle = new Map<string, Working>()
  const keyAlias = new Map<string, string>()
  let unknownTags = 0
  for (const t of raw) {
    const titleKey = normalizeTitleKey(t.title)
    if (!titleKey) continue
    const chunkIds = new Set<string>()
    for (const tag of t.chunks) {
      const chunk = chunksByTag.get(tag.trim())
      if (chunk) chunkIds.add(chunk.id)
      else unknownTags++
    }
    const existing = byTitle.get(titleKey)
    if (existing) {
      for (const id of chunkIds) existing.chunkIds.add(id)
      for (const p of t.prerequisiteKeys) existing.prerequisiteKeys.push(p)
      existing.thin = existing.thin && t.thin
      if (!existing.summary && t.summary) existing.summary = t.summary
      keyAlias.set(t.key, existing.key)
      continue
    }
    byTitle.set(titleKey, {
      key: t.key,
      title: t.title.trim().slice(0, MAX_TITLE),
      titleKey,
      summary: t.summary.trim().slice(0, MAX_SUMMARY),
      weight: Math.min(10, Math.max(1, Math.round(t.weight) || 5)),
      parentKey: t.parentKey,
      prerequisiteKeys: [...t.prerequisiteKeys],
      chunkIds,
      thin: t.thin,
    })
  }
  if (unknownTags > 0) warnings.push(`${unknownTags} chunk reference(s) did not exist and were dropped`)
  const resolve = (key: string): string => {
    let k = key
    for (let i = 0; i < 5 && keyAlias.has(k); i++) k = keyAlias.get(k)!
    return k
  }

  let list = [...byTitle.values()]
  const exists = (key: string) => list.some((t) => t.key === key)

  // 2. Parents: must exist, not self; cut cycles.
  for (const t of list) {
    if (t.parentKey === null) continue
    const parent = resolve(t.parentKey)
    t.parentKey = parent !== t.key && exists(parent) ? parent : null
  }
  const parentOf = new Map(list.map((t) => [t.key, t.parentKey]))
  for (const t of list) {
    const seen = new Set<string>([t.key])
    let cur = t.parentKey
    while (cur) {
      if (seen.has(cur)) {
        t.parentKey = null
        parentOf.set(t.key, null)
        warnings.push(`parent cycle at "${t.title}" was cut`)
        break
      }
      seen.add(cur)
      cur = parentOf.get(cur) ?? null
    }
  }

  // 3. Drop topics with no chunk of their own and no children (nothing to rely on).
  const hasChildren = (key: string) => list.some((t) => t.parentKey === key)
  const before = list.length
  list = list.filter((t) => t.chunkIds.size > 0 || hasChildren(t.key))
  if (list.length < before) warnings.push(`${before - list.length} topic(s) without any source chunk were dropped`)
  const keep = new Set(list.map((t) => t.key))
  for (const t of list) if (t.parentKey && !keep.has(t.parentKey)) t.parentKey = null

  // 4. Limit.
  if (list.length > MAX_TOPICS) {
    warnings.push(`topic map cut from ${list.length} to ${MAX_TOPICS} topics`)
    list = list.slice(0, MAX_TOPICS)
    const kept = new Set(list.map((t) => t.key))
    for (const t of list) if (t.parentKey && !kept.has(t.parentKey)) t.parentKey = null
  }

  // 5. Parents without chunks of their own rely on their children's chunks.
  const childrenOf = new Map<string, Working[]>()
  for (const t of list) {
    if (t.parentKey) childrenOf.set(t.parentKey, [...(childrenOf.get(t.parentKey) ?? []), t])
  }
  const collect = (t: Working, seen = new Set<string>()): Set<string> => {
    if (seen.has(t.key)) return new Set()
    seen.add(t.key)
    const ids = new Set(t.chunkIds)
    for (const c of childrenOf.get(t.key) ?? []) for (const id of collect(c, seen)) ids.add(id)
    return ids
  }
  for (const t of list) if (t.chunkIds.size === 0) t.chunkIds = collect(t)

  // 6. Prerequisites: existing, not self, acyclic.
  const finalKeys = new Set(list.map((t) => t.key))
  for (const t of list) {
    t.prerequisiteKeys = [...new Set(t.prerequisiteKeys.map(resolve))].filter(
      (k) => k !== t.key && finalKeys.has(k)
    )
  }
  const prereq = new Map(list.map((t) => [t.key, t.prerequisiteKeys]))
  const state = new Map<string, 0 | 1 | 2>()
  const visit = (key: string) => {
    state.set(key, 1)
    for (const dep of [...(prereq.get(key) ?? [])]) {
      if (state.get(dep) === 1) {
        prereq.set(key, (prereq.get(key) ?? []).filter((k) => k !== dep))
        warnings.push(`prerequisite cycle ${key} -> ${dep} was cut`)
      } else if (!state.has(dep)) visit(dep)
    }
    state.set(key, 2)
  }
  for (const t of list) if (!state.has(t.key)) visit(t.key)

  // 7. Final topics.
  const chunkById = new Map<string, PromptChunk>()
  for (const c of chunksByTag.values()) chunkById.set(c.id, c)
  const topics: DraftTopic[] = list.map((t) => {
    const chunkIds = [...t.chunkIds].sort((a, b) => (order.get(a) ?? 0) - (order.get(b) ?? 0))
    const words = chunkIds.reduce((n, id) => n + wordCount(chunkById.get(id)?.text ?? ""), 0)
    const materialIds = [...new Set(chunkIds.map((id) => chunkById.get(id)?.materialId).filter((m): m is string => Boolean(m)))]
    const thin = t.thin || words < THIN_TOPIC_WORDS
    return {
      key: t.key,
      title: t.title,
      titleKey: t.titleKey,
      summary: t.summary,
      weight: t.weight,
      parentKey: t.parentKey,
      prerequisiteKeys: prereq.get(t.key) ?? [],
      chunkIds,
      materialIds,
      status: thin ? "thin" : "ok",
      effort: estimateEffort(words),
      words,
    }
  })

  const covered = new Set(topics.flatMap((t) => t.chunkIds))
  const uncoveredChunkIds = [...order.keys()].filter((id) => !covered.has(id))
  if (uncoveredChunkIds.length > 0) {
    warnings.push(`${uncoveredChunkIds.length} chunk(s) are not part of any topic`)
  }
  return { topics, warnings, uncoveredChunkIds }
}
