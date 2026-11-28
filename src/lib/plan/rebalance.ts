/**
 * Rebalance summary (pure, see rebalance.test.ts): what changed between the
 * plan the learner had and the one just computed, as data. The UI turns it
 * into the Banner copy ("Plan rebalanced. Each day is about 5 minutes longer.
 * Nothing was dropped."), so nothing in here is wording and nothing punishes:
 * a missed day only appears as a count.
 *
 * Banner mapping for the screen package (`code` + params):
 *   first_plan      no plan existed before
 *   nothing_changed same minutes on the same days
 *   days_longer     avgDayDeltaMin > 0: "each day is about N minutes longer"
 *   days_shorter    avgDayDeltaMin < 0: "each day is about N minutes shorter"
 *   rescheduled     same average, different days
 *   shortfall       not everything fits: shortfallMin, see the course's fixes
 * `nothingDropped` says whether to add "Nothing was dropped".
 */
import type { BackwardsPlan } from "./backwards"


export type RebalanceReason = "missed_days" | "inputs_changed" | "manual" | "daily"

export type PlanSnapshot = {
  /** Planned minutes of the open (not done) work per day, days >= `from`. */
  days: { date: string; minutes: number }[]
  /** `moduleId:topicId` of learn tasks that were planned. */
  learnTopics: string[]
  /** moduleId -> exam date the plan was built for. */
  exams: Record<string, string>
}

export type RebalanceSummary = {
  /** ISO instant. */
  at: string
  reason: RebalanceReason
  /** First day recomputed (the learner's local today). */
  from: string
  code: "first_plan" | "nothing_changed" | "days_longer" | "days_shorter" | "rescheduled" | "shortfall"
  /** Days before `from` whose planned work was not done. */
  missedDays: number
  missedMin: number
  /** Average change per remaining day with work, in minutes (positive = longer). */
  avgDayDeltaMin: number
  daysAffected: number
  nothingDropped: boolean
  droppedTopics: { moduleId: string; topicId: string }[]
  shortfallMin: number
  movedExams: { moduleId: string; from: string; to: string }[]
  changed: boolean
}

/** Snapshot of the open work in a computed plan (for storing as the next "before"). */
export function snapshotOf(plan: BackwardsPlan, from: string): PlanSnapshot {
  const days: PlanSnapshot["days"] = []
  const topics = new Set<string>()
  for (const d of plan.days) {
    if (d.date < from) continue
    const open = d.tasks.filter((t) => !t.done)
    const minutes = open.reduce((s, t) => s + t.minutes, 0)
    if (minutes > 0) days.push({ date: d.date, minutes })
    for (const t of open) if (t.type === "learn_topic" && t.topicId) topics.add(`${t.moduleId}:${t.topicId}`)
  }
  const exams = Object.fromEntries(plan.courses.map((c) => [c.moduleId, c.examDate]))
  return { days, learnTopics: [...topics].sort(), exams }
}

export function summarizeRebalance(input: {
  before: PlanSnapshot | null
  after: BackwardsPlan
  from: string
  at: Date
  reason: RebalanceReason
  missedDays?: number
  missedMin?: number
}): RebalanceSummary {
  const { before, after, from } = input
  const now = snapshotOf(after, from)
  const shortfallMin = after.courses.reduce((s, c) => s + (c.shortfall?.minutes ?? 0), 0)
  const unplaced = new Set(
    after.courses.flatMap((c) => (c.shortfall?.unplacedTopicIds ?? []).map((t) => `${c.moduleId}:${t}`))
  )
  const base = {
    at: input.at.toISOString(),
    reason: input.reason,
    from,
    missedDays: input.missedDays ?? 0,
    missedMin: input.missedMin ?? 0,
    shortfallMin,
  }
  if (!before) {
    return {
      ...base,
      code: shortfallMin > 0 ? "shortfall" : "first_plan",
      avgDayDeltaMin: 0,
      daysAffected: 0,
      nothingDropped: unplaced.size === 0,
      droppedTopics: [],
      movedExams: [],
      changed: true,
    }
  }
  const was = new Map(before.days.map((d) => [d.date, d.minutes]))
  const is = new Map(now.days.map((d) => [d.date, d.minutes]))
  const dates = [...new Set([...was.keys(), ...is.keys()])]
  const paired = dates.filter((d) => was.has(d) && is.has(d))
  let delta: number
  if (paired.length > 0) {
    delta = paired.reduce((s, d) => s + (is.get(d)! - was.get(d)!), 0) / paired.length
  } else {
    const mean = (m: Map<string, number>) => (m.size === 0 ? 0 : [...m.values()].reduce((s, x) => s + x, 0) / m.size)
    delta = mean(is) - mean(was)
  }
  const daysAffected = dates.filter((d) => (was.get(d) ?? 0) !== (is.get(d) ?? 0)).length
  const beforeTopics = new Set(before.learnTopics)
  const droppedTopics = [...unplaced]
    .filter((k) => beforeTopics.has(k))
    .sort()
    .map((k) => {
      const [moduleId, ...rest] = k.split(":")
      return { moduleId: moduleId!, topicId: rest.join(":") }
    })
  const movedExams = Object.entries(now.exams)
    .filter(([m, d]) => before.exams[m] != null && before.exams[m] !== d)
    .map(([moduleId, to]) => ({ moduleId, from: before.exams[moduleId]!, to }))
    .sort((a, b) => (a.moduleId < b.moduleId ? -1 : 1))
  const avgDayDeltaMin = Math.round(delta)
  const code: RebalanceSummary["code"] =
    shortfallMin > 0
      ? "shortfall"
      : daysAffected === 0
        ? "nothing_changed"
        : avgDayDeltaMin > 0
          ? "days_longer"
          : avgDayDeltaMin < 0
            ? "days_shorter"
            : "rescheduled"
  return {
    ...base,
    code,
    avgDayDeltaMin,
    daysAffected,
    nothingDropped: droppedTopics.length === 0 && shortfallMin === 0,
    droppedTopics,
    movedExams,
    changed: code !== "nothing_changed",
  }
}

/** Planned minutes of the days before `from` that were not done (for the "missed" counts). */
export function missedOf(
  past: { date: string; plannedMin: number; doneMin: number }[],
  from: string
): { missedDays: number; missedMin: number } {
  const missed = past.filter((d) => d.date < from && d.plannedMin > d.doneMin)
  return { missedDays: missed.length, missedMin: missed.reduce((s, d) => s + (d.plannedMin - d.doneMin), 0) }
}

