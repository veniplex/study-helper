/**
 * Readiness per topic, course and exam (pure, see readiness.test.ts). The
 * concept uses "readiness" everywhere but never defines it; this is the
 * definition (data-model open point "readiness formula").
 *
 * Element readiness at a target time T = the FSRS retrievability at T: the
 * probability the learner still recalls the element at T if they did not
 * study again, from stability and the time since the last review (same
 * scheduler as the reviews). T is "now" for current readiness and the start
 * of the exam day for "ready by the exam".
 * - Not introduced yet (no state, or never reviewed and not introduced) → 0.
 * - Introduced by a unit but never retrieved (no review yet) → 0 as well:
 *   seeing something once is not recall. It does make the topic leave `new`.
 *
 * Which elements count: status `ready` elements only (drafts and flagged or
 * retired elements are not learner-visible). Excluded, and reported: elements
 * whose newest grading is disputed (7.3: excluded until re-graded or
 * self-graded).
 *
 * Group readiness = mean over the counted elements; with `weightByDifficulty`
 * each element weighs its `difficulty` (1–5, unrated = 3) — the only weight
 * the data model offers. Legacy elements (migrated 1.x cards/questions) have
 * no topic: they count for their course, never for a topic.
 *
 * Topic status (design system: new | weak | shaky | solid):
 * - new:    nothing counted, or no counted element introduced yet
 * - weak:   readiness < 0.50
 * - shaky:  0.50 ≤ readiness < 0.80, or ≥ 0.80 while some element is still
 *           not introduced, or the topic is `thin` (too little material to
 *           claim "solid"), or fewer than MIN_SOLID_ELEMENTS elements count
 * - solid:  readiness ≥ 0.80, everything introduced, not thin
 * 0.80 sits below FSRS's target retention (0.90 at the due date): a topic
 * whose elements are all reviewed on time stays solid between reviews.
 */
import { retrievabilityAt } from "@/lib/learning/fsrs"
import { computeReadiness, type Readiness as CapacityReadiness } from "@/lib/plan/readiness"
import type { ContentStatus, KnowledgeElementOrigin } from "@/lib/model"

export const WEAK_BELOW = 0.5
export const SOLID_FROM = 0.8
export const MIN_SOLID_ELEMENTS = 2

export type TopicStatusName = "new" | "weak" | "shaky" | "solid"

export type ReadinessMemory = {
  state: number
  stability: number
  reps: number
  lastReview: Date | null
  introducedAt: Date | null
}

export type ReadinessElement = {
  id: string
  topicId: string | null
  moduleId: string | null
  origin: KnowledgeElementOrigin
  status: ContentStatus
  /** 1 (easy) – 5 (hard); null = not rated. */
  difficulty: number | null
  memory: ReadinessMemory | null
  /** Newest grading of one of its attempts is disputed. */
  disputed: boolean
}

export type ReadinessSummary = {
  /** 0–1, null when no element counts. */
  readiness: number | null
  status: TopicStatusName
  counted: number
  introduced: number
  notIntroduced: number
  legacy: number
  excluded: { disputed: number; notReady: number }
  thin: boolean
}

export function isIntroduced(m: ReadinessMemory | null): boolean {
  return m != null && (m.introducedAt != null || m.reps > 0)
}

/** Readiness (0–1) of one element at `at`. */
export function elementReadiness(m: ReadinessMemory | null, at: Date): number {
  if (!m) return 0
  return retrievabilityAt(m, at)
}

export function topicStatus(s: {
  readiness: number | null
  counted: number
  introduced: number
  notIntroduced: number
  thin: boolean
}): TopicStatusName {
  if (s.readiness == null || s.counted === 0 || s.introduced === 0) return "new"
  if (s.readiness < WEAK_BELOW) return "weak"
  if (s.readiness < SOLID_FROM) return "shaky"
  if (s.notIntroduced > 0 || s.thin || s.counted < MIN_SOLID_ELEMENTS) return "shaky"
  return "solid"
}

export function summarizeReadiness(
  elements: readonly ReadinessElement[],
  at: Date,
  opts: { thin?: boolean; weightByDifficulty?: boolean } = {}
): ReadinessSummary {
  let sum = 0
  let weights = 0
  let counted = 0
  let introduced = 0
  let legacy = 0
  let disputed = 0
  let notReady = 0
  for (const e of elements) {
    if (e.status !== "ready") {
      notReady++
      continue
    }
    if (e.disputed) {
      disputed++
      continue
    }
    const w = opts.weightByDifficulty ? Math.min(5, Math.max(1, e.difficulty ?? 3)) : 1
    sum += w * elementReadiness(e.memory, at)
    weights += w
    counted++
    if (isIntroduced(e.memory)) introduced++
    if (e.origin === "legacy") legacy++
  }
  const readiness = counted === 0 ? null : sum / weights
  const thin = opts.thin ?? false
  const notIntroduced = counted - introduced
  return {
    readiness,
    status: topicStatus({ readiness, counted, introduced, notIntroduced, thin }),
    counted,
    introduced,
    notIntroduced,
    legacy,
    excluded: { disputed, notReady },
    thin,
  }
}

/** Topic readiness: the topic's elements only (legacy elements have no topic). */
export function topicReadiness(
  topic: { id: string; status: "ok" | "thin" },
  elements: readonly ReadinessElement[],
  at: Date,
  opts: { weightByDifficulty?: boolean } = {}
): ReadinessSummary {
  return summarizeReadiness(
    elements.filter((e) => e.topicId === topic.id),
    at,
    { ...opts, thin: topic.status === "thin" }
  )
}

export type CourseReadiness =
  | { source: "memory"; summary: ReadinessSummary; at: Date }
  /** The course has no knowledge elements yet: the 1.x capacity traffic light. */
  | { source: "capacity_fallback"; trafficLight: CapacityReadiness; remainingMinutes: number; capacityMinutes: number }
  | { source: "none" }

/**
 * Course (or exam, with `at` = exam day) readiness over all counted elements
 * of the course, topic or not. Without any knowledge element it falls back,
 * clearly labelled, to the 1.x plan traffic light (`computeReadiness`), when
 * the plan inputs are available.
 */
export function courseReadiness(
  elements: readonly ReadinessElement[],
  at: Date,
  fallback?: { remainingMinutes: number; capacityMinutes: number } | null,
  opts: { weightByDifficulty?: boolean } = {}
): CourseReadiness {
  if (elements.length > 0) return { source: "memory", summary: summarizeReadiness(elements, at, opts), at }
  if (fallback) {
    return {
      source: "capacity_fallback",
      trafficLight: computeReadiness(fallback),
      remainingMinutes: fallback.remainingMinutes,
      capacityMinutes: fallback.capacityMinutes,
    }
  }
  return { source: "none" }
}
