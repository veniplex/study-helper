/**
 * Pure helpers of the topic map screen: grouping by parent topic, reordering within a
 * group (the course keeps ONE flat order, so a group move rewrites only the slots the
 * group occupies) and the "weakest topic" the hero action opens.
 */

export type TreeTopic = { id: string; parentId: string | null }

export type TopicGroup<T extends TreeTopic> = { root: T; children: T[] }

/** Parent of a topic as far as it is visible; orphans (parent deleted or merged) count as top level. */
function visibleParent<T extends TreeTopic>(topic: T, ids: Set<string>): string | null {
  return topic.parentId && ids.has(topic.parentId) && topic.parentId !== topic.id
    ? topic.parentId
    : null
}

/** Top-level topics in order, each with its children in order. Deeper levels fold under their top-level ancestor. */
export function groupByParent<T extends TreeTopic>(topics: readonly T[]): TopicGroup<T>[] {
  const ids = new Set(topics.map((t) => t.id))
  const byId = new Map(topics.map((t) => [t.id, t]))
  const rootOf = (t: T): string => {
    let cur = t
    for (let i = 0; i < 50; i++) {
      const parent = visibleParent(cur, ids)
      if (!parent) return cur.id
      cur = byId.get(parent)!
    }
    return cur.id
  }
  const groups = new Map<string, TopicGroup<T>>()
  for (const t of topics) {
    if (rootOf(t) === t.id) groups.set(t.id, { root: t, children: [] })
  }
  for (const t of topics) {
    const root = rootOf(t)
    if (root !== t.id) groups.get(root)?.children.push(t)
  }
  return [...groups.values()]
}

/** Ids in the flat order that share this topic's (visible) parent, in order. */
export function siblingIds<T extends TreeTopic>(topics: readonly T[], id: string): string[] {
  const ids = new Set(topics.map((t) => t.id))
  const me = topics.find((t) => t.id === id)
  if (!me) return []
  const parent = visibleParent(me, ids)
  return topics.filter((t) => visibleParent(t, ids) === parent).map((t) => t.id)
}

/** Puts `newSiblings` into the slots the old siblings held in the flat order. */
export function applySiblingOrder(
  flat: readonly string[],
  oldSiblings: readonly string[],
  newSiblings: readonly string[]
): string[] {
  const set = new Set(oldSiblings)
  let next = 0
  return flat.map((id) => (set.has(id) ? newSiblings[next++]! : id))
}

function reorder<T extends TreeTopic>(
  topics: readonly T[],
  id: string,
  toIndexOf: (siblings: string[]) => number
): string[] | null {
  const siblings = siblingIds(topics, id)
  const from = siblings.indexOf(id)
  const to = toIndexOf(siblings)
  if (from < 0 || to < 0 || to >= siblings.length || from === to) return null
  const reordered = [...siblings]
  reordered.splice(from, 1)
  reordered.splice(to, 0, id)
  return applySiblingOrder(
    topics.map((t) => t.id),
    siblings,
    reordered
  )
}

/** New flat order after moving a topic one place up (-1) or down (+1) among its siblings; null at the ends. */
export function moveSibling<T extends TreeTopic>(
  topics: readonly T[],
  id: string,
  delta: -1 | 1
): string[] | null {
  return reorder(topics, id, (siblings) => siblings.indexOf(id) + delta)
}

/** New flat order after dragging `activeId` onto `overId`; null when they are not siblings or equal. */
export function dropOnSibling<T extends TreeTopic>(
  topics: readonly T[],
  activeId: string,
  overId: string
): string[] | null {
  return reorder(topics, activeId, (siblings) => siblings.indexOf(overId))
}

export type WeakestCandidate = {
  id: string
  readiness: number | null
  elements: number
  thin?: boolean
  relevant: boolean
}

/**
 * The topic "Practise weakest topic" opens: the lowest readiness among topics the learner
 * has started; with nothing started yet, the first topic that has elements. Thin topics,
 * topics without elements and topics marked not relevant are never offered.
 */
export function weakestTopic(topics: readonly WeakestCandidate[]): string | null {
  const usable = topics.filter((t) => t.relevant && !t.thin && t.elements > 0)
  const started = usable.filter((t) => t.readiness != null)
  if (started.length > 0) {
    return started.reduce((worst, t) => (t.readiness! < worst.readiness! ? t : worst)).id
  }
  return usable[0]?.id ?? null
}

/** Sum of the effort estimates; null when none is known. */
export function totalEffortMinutes(effort: {
  learn: number | null
  consolidate: number | null
  simulate: number | null
}): number | null {
  const parts = [effort.learn, effort.consolidate, effort.simulate].filter(
    (n): n is number => n != null
  )
  return parts.length === 0 ? null : parts.reduce((a, b) => a + b, 0)
}
