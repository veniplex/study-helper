/**
 * The unified plan read model (pure, see unified.test.ts): ONE plan that holds
 * both kinds of courses side by side.
 *
 * - Concept courses (topic map with knowledge elements) come from `plan_day`:
 *   one entry per planned task (`learn_topic`, `review`, `unit`, `mock_exam`).
 * - Legacy courses (no knowledge elements) come from the 1.x session plan: one
 *   `legacy_session` entry per session (`assignment` when the session consists
 *   of assignment tasks only), with its tasks as `subtasks`.
 * Calendar blocks that the backwards plan projected into `plan_session`
 * (origin `backwards`) are NOT listed again: their tasks are the plan_day tasks.
 *
 * Shape for the screen package:
 *   days     the day list: tasks per day with planned and done minutes
 *   weeks    WeekBars: seven bars (Monday first) with planned vs done minutes
 *   courses  PhaseTimeline per course: phases Learn, Consolidate, Simulate (and
 *            the short taper) with progress and state, plus the status,
 *            shortfall with its fixes, and the start target
 *   rebalance the last rebalance summary (Banner), null when none
 */
import type { CoursePlan, PlanPhase, PlannedTask, Shortfall } from "./backwards"
import type { RebalanceSummary } from "./rebalance"

export type UnifiedTaskKind = "learn_topic" | "review" | "unit" | "mock_exam" | "legacy_session" | "assignment"

export type UnifiedTask = {
  id: string
  source: "plan_day" | "plan_session"
  kind: UnifiedTaskKind
  phase: PlanPhase | null
  moduleId: string
  courseName: string
  topicId: string | null
  title: string | null
  minutes: number
  done: boolean
  /** Calendar block id (legacy sessions). */
  sessionId: string | null
  /** "HH:mm" for legacy sessions; null for plan_day tasks. */
  startTime: string | null
  /** Legacy sessions: the plan tasks inside. */
  subtasks: { id: string; title: string; done: boolean; assignment: boolean }[]
}

export type UnifiedDay = { date: string; plannedMin: number; doneMin: number; tasks: UnifiedTask[] }

export type WeekBars = {
  /** Monday of the week. */
  weekStart: string
  bars: { date: string; plannedMin: number; doneMin: number }[]
}

export type TimelinePhase = {
  phase: PlanPhase
  from: string
  to: string
  plannedMin: number
  requiredMin: number
  /** 0..1, see `phaseProgress`. */
  progress: number
  state: "done" | "current" | "upcoming"
}

export type UnifiedCourse = {
  moduleId: string
  courseName: string
  kind: "concept" | "legacy"
  examDate: string | null
  daysToExam: number | null
  status: CoursePlan["status"] | "no_exam" | "legacy"
  startTarget: string | null
  phases: TimelinePhase[]
  plannedMin: number
  shortfall: Shortfall | null
}

export type UnifiedPlan = {
  today: string
  days: UnifiedDay[]
  weeks: WeekBars[]
  courses: UnifiedCourse[]
  rebalance: RebalanceSummary | null
}

export type LegacySessionRow = {
  id: string
  date: string
  startTime: string
  durationMinutes: number
  done: boolean
  moduleId: string
  origin: "sessions" | "backwards"
  tasks: { id: string; title: string; done: boolean; sourceKind: string }[]
}

const DAY_MS = 86_400_000
const dayNum = (k: string) => Math.round(Date.parse(`${k}T00:00:00Z`) / DAY_MS)
const keyOf = (n: number) => new Date(n * DAY_MS).toISOString().slice(0, 10)
const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)

export function daysBetween(from: string, to: string): number {
  return dayNum(to) - dayNum(from)
}

const ORDER: Record<UnifiedTaskKind, number> = { review: 0, learn_topic: 1, unit: 2, mock_exam: 3, assignment: 4, legacy_session: 5 }

export function buildUnifiedDays(input: {
  planDays: { date: string; tasks: PlannedTask[] }[]
  sessions: LegacySessionRow[]
  courseNames: ReadonlyMap<string, string>
}): UnifiedDay[] {
  const byDate = new Map<string, UnifiedTask[]>()
  const push = (date: string, t: UnifiedTask) => byDate.set(date, [...(byDate.get(date) ?? []), t])
  for (const d of input.planDays) {
    for (const t of d.tasks) {
      push(d.date, {
        id: t.id,
        source: "plan_day",
        kind: t.type ?? (t.kind === "learn" ? "learn_topic" : t.kind === "simulate" ? "mock_exam" : "review"),
        phase: t.phase ?? null,
        moduleId: t.moduleId,
        courseName: input.courseNames.get(t.moduleId) ?? "",
        topicId: t.topicId ?? null,
        title: t.title ?? null,
        minutes: t.minutes,
        done: t.done,
        sessionId: null,
        startTime: null,
        subtasks: [],
      })
    }
  }
  for (const s of input.sessions) {
    if (s.origin === "backwards") continue
    const allAssignments = s.tasks.length > 0 && s.tasks.every((t) => t.sourceKind === "assignment")
    push(s.date, {
      id: s.id,
      source: "plan_session",
      kind: allAssignments ? "assignment" : "legacy_session",
      phase: null,
      moduleId: s.moduleId,
      courseName: input.courseNames.get(s.moduleId) ?? "",
      topicId: null,
      title: s.tasks[0]?.title ?? null,
      minutes: s.durationMinutes,
      done: s.done,
      sessionId: s.id,
      startTime: s.startTime,
      subtasks: s.tasks.map((t) => ({ id: t.id, title: t.title, done: t.done, assignment: t.sourceKind === "assignment" })),
    })
  }
  return [...byDate.entries()]
    .sort((a, b) => cmp(a[0], b[0]))
    .map(([date, tasks]) => {
      const sorted = [...tasks].sort(
        (a, b) =>
          // Calendar blocks with a time first, then the day's flexible tasks.
          Number(b.startTime != null) - Number(a.startTime != null) ||
          cmp(a.startTime ?? "", b.startTime ?? "") ||
          ORDER[a.kind] - ORDER[b.kind] ||
          cmp(a.moduleId, b.moduleId) ||
          cmp(a.id, b.id)
      )
      return {
        date,
        plannedMin: sorted.reduce((s, t) => s + t.minutes, 0),
        doneMin: sorted.filter((t) => t.done).reduce((s, t) => s + t.minutes, 0),
        tasks: sorted,
      }
    })
}

/** WeekBars: the Monday-first weeks that cover [from, to], planned vs done minutes per day. */
export function buildWeeks(days: readonly UnifiedDay[], from: string, to: string): WeekBars[] {
  const by = new Map(days.map((d) => [d.date, d]))
  const monday = (k: string) => {
    const n = dayNum(k)
    return n - ((new Date(n * DAY_MS).getUTCDay() + 6) % 7)
  }
  const out: WeekBars[] = []
  for (let w = monday(from); w <= dayNum(to); w += 7) {
    out.push({
      weekStart: keyOf(w),
      bars: Array.from({ length: 7 }, (_, i) => {
        const date = keyOf(w + i)
        const d = by.get(date)
        return { date, plannedMin: d?.plannedMin ?? 0, doneMin: d?.doneMin ?? 0 }
      }),
    })
  }
  return out
}

/** What the PhaseTimeline shows as progress per phase. */
export type ProgressInputs = {
  /** Introduced elements / counted elements (learn). */
  introducedShare: number
  /** Current course readiness 0..1 (consolidate); null = unknown. */
  readiness: number | null
  /** Done simulate minutes and all simulate minutes planned in total (simulate). */
  simulateDoneMin: number
  simulateTotalMin: number
}

/**
 * Progress per phase: Learn = share of elements introduced; Consolidate =
 * current readiness (how well the introduced material sticks); Simulate = done
 * share of the simulate minutes; Taper = share of its days that have passed.
 * A phase that has ended is shown as done only if its progress reached 1 or
 * its window is over (the plan moved on).
 */
export function phaseProgress(
  p: { phase: PlanPhase; from: string; to: string },
  inputs: ProgressInputs,
  today: string
): number {
  const clamp01 = (n: number) => Math.max(0, Math.min(1, n))
  switch (p.phase) {
    case "learn":
      return clamp01(inputs.introducedShare)
    case "consolidate":
      return clamp01(inputs.readiness ?? 0)
    case "simulate":
      return inputs.simulateTotalMin > 0 ? clamp01(inputs.simulateDoneMin / inputs.simulateTotalMin) : 0
    case "taper": {
      const len = daysBetween(p.from, p.to) + 1
      return clamp01((daysBetween(p.from, today) + 1) / len)
    }
  }
}

export function buildTimeline(plan: CoursePlan, inputs: ProgressInputs, today: string): TimelinePhase[] {
  return plan.phases.map((p) => ({
    ...p,
    progress: Math.round(phaseProgress(p, inputs, today) * 100) / 100,
    state: today > p.to ? "done" : today >= p.from ? "current" : "upcoming",
  }))
}
