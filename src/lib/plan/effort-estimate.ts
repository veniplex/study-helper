/**
 * F19 "Estimate effort", the deterministic part (pure, see effort-estimate.test.ts).
 *
 * The plan must work with the model switched off, so the minutes per topic come
 * from a plain formula over the topic's knowledge elements and the learner's
 * pace. F19 (the model) only refines them, and its numbers are clamped to a
 * band around the formula, so a wild answer can never wreck the plan.
 *
 * Formula, per topic, over its `ready` elements:
 *
 *   learn       = round5( sum over elements of LEARN_MIN[type] x difficulty factor )
 *                 x speed x realism
 *   consolidate = round5( elements x REVIEWS_PER_ELEMENT x seconds per review / 60 )
 *   simulate    = round5( learn before pace x SIMULATE_SHARE )
 *
 * - LEARN_MIN: minutes to take in one element for the first time (fact 1.5,
 *   concept 4, structure 4, principle 5, procedure 6, case 6, argument 6,
 *   production 8).
 * - difficulty factor: 0.7 + 0.15 x (difficulty - 1), so 0.7 (1) ... 1.3 (5);
 *   unrated counts as 1.0.
 * - speed = learner's median seconds per review / 30, clamped to 0.6..1.8, and
 *   only used with 20 or more samples (else 1). Slow learners get more minutes.
 * - realism = 1 / done ratio (done minutes / planned minutes of the last
 *   weeks), clamped to 1..1.4, only with a ratio between 0.4 and 1 and 5 or more
 *   days: a learner who usually finishes 70 % of a day's plan needs more time
 *   per task than the plan assumed.
 * - REVIEWS_PER_ELEMENT = 3.5 (the first reviews until the interval is weeks).
 * Each phase is at least 5 minutes for a topic with elements. A topic without
 * ready elements keeps its volume-based estimate (F02), or 0.
 *
 * Model numbers are accepted only inside [formula / 2, formula x 2]; outside
 * they are replaced by the formula value for that phase.
 */
import type { KnowledgeType } from "@/lib/model"

export type Effort = { learn: number; consolidate: number; simulate: number }

export const LEARN_MIN: Record<KnowledgeType, number> = {
  fact: 1.5,
  concept: 4,
  structure: 4,
  principle: 5,
  procedure: 6,
  case: 6,
  argument: 6,
  production: 8,
}
export const REVIEWS_PER_ELEMENT = 3.5
export const SIMULATE_SHARE = 0.25
export const DEFAULT_REVIEW_SECONDS = 30
export const CLAMP_BAND = 2

export type Pace = {
  /** Median seconds per card/question attempt; null = unknown. */
  secondsPerReview: number | null
  /** Attempts behind `secondsPerReview`. */
  reviewSamples: number
  /** done minutes / planned minutes over recent plan days; null = unknown. */
  doneRatio: number | null
  /** Plan days behind `doneRatio`. */
  doneDays: number
}

export const UNKNOWN_PACE: Pace = { secondsPerReview: null, reviewSamples: 0, doneRatio: null, doneDays: 0 }

export type EffortTopic = {
  id: string
  /** Ready elements by type. */
  byType: Partial<Record<KnowledgeType, number>>
  /** Ready elements by difficulty 1..5 (index 0..4) and the unrated ones. */
  difficulty: { counts: [number, number, number, number, number]; unrated: number }
  /** The estimate stored now (F02 volume estimate or an earlier F19 result). */
  current: Effort | null
}

const round5 = (m: number) => Math.max(5, Math.round(m / 5) * 5)
const clamp = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, n))

export function elementCount(t: EffortTopic): number {
  return Object.values(t.byType).reduce((s, n) => s + (n ?? 0), 0)
}

export function speedFactor(pace: Pace): number {
  if (pace.secondsPerReview == null || pace.reviewSamples < 20) return 1
  return clamp(pace.secondsPerReview / DEFAULT_REVIEW_SECONDS, 0.6, 1.8)
}

export function realismFactor(pace: Pace): number {
  const r = pace.doneRatio
  if (r == null || pace.doneDays < 5 || r < 0.4 || r >= 1) return 1
  return clamp(1 / r, 1, 1.4)
}

/** Deterministic estimate for one topic. */
export function fallbackEffort(t: EffortTopic, pace: Pace = UNKNOWN_PACE): Effort {
  const n = elementCount(t)
  if (n === 0) return t.current ?? { learn: 0, consolidate: 0, simulate: 0 }
  // Mean difficulty factor over the topic's elements (the type mix and the
  // difficulty spread are independent here: only counts are known).
  const rated = t.difficulty.counts.reduce((s, c) => s + c, 0)
  const factorSum = t.difficulty.counts.reduce((s, c, i) => s + c * (0.7 + 0.15 * i), 0) + t.difficulty.unrated * 1.0
  const meanFactor = rated + t.difficulty.unrated > 0 ? factorSum / (rated + t.difficulty.unrated) : 1
  const raw =
    Object.entries(t.byType).reduce((s, [type, c]) => s + (c ?? 0) * (LEARN_MIN[type as KnowledgeType] ?? 4), 0) *
    meanFactor
  const seconds =
    pace.secondsPerReview != null && pace.reviewSamples >= 20 ? pace.secondsPerReview : DEFAULT_REVIEW_SECONDS
  return {
    learn: round5(raw * speedFactor(pace) * realismFactor(pace)),
    consolidate: round5((n * REVIEWS_PER_ELEMENT * seconds) / 60),
    simulate: round5(raw * SIMULATE_SHARE),
  }
}

/** Accepts the model's minutes only inside the band around the formula. */
export function clampModelEffort(
  model: Effort,
  formula: Effort,
  band = CLAMP_BAND
): { effort: Effort; rejected: (keyof Effort)[] } {
  const rejected: (keyof Effort)[] = []
  const pick = (k: keyof Effort): number => {
    const v = model[k]
    const f = formula[k]
    const ok = Number.isFinite(v) && v >= 0 && (f === 0 ? v === 0 : v >= f / band && v <= f * band)
    if (!ok) {
      rejected.push(k)
      return f
    }
    return Math.round(v)
  }
  const effort = { learn: pick("learn"), consolidate: pick("consolidate"), simulate: pick("simulate") }
  return { effort, rejected }
}

/** Marker the topic-edit API must add when the learner sets a topic's minutes by hand. */
export const EFFORT_EDITED_MARKER = "effort"

/** True for a topic whose minutes the learner edited: F19 never overwrites them. */
export function effortEditedByLearner(edited: readonly string[]): boolean {
  return edited.includes(EFFORT_EDITED_MARKER)
}

/**
 * The rows F19 may write: topics the learner did not edit. `estimates` are the
 * (already clamped) minutes per topic; unchanged values are dropped.
 */
export function writableEstimates(
  topics: readonly { id: string; edited: readonly string[]; current: Effort | null }[],
  estimates: ReadonlyMap<string, Effort>
): { id: string; effort: Effort }[] {
  const out: { id: string; effort: Effort }[] = []
  for (const t of topics) {
    const e = estimates.get(t.id)
    if (!e || effortEditedByLearner(t.edited)) continue
    const c = t.current
    if (c && c.learn === e.learn && c.consolidate === e.consolidate && c.simulate === e.simulate) continue
    out.push({ id: t.id, effort: e })
  }
  return out
}
