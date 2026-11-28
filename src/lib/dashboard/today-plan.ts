import "server-only"
import { cache } from "react"
import { and, asc, eq, gte, inArray, lt, lte, or, ne } from "drizzle-orm"
import { db } from "@/db"
import { assignment, planDay, planSession, semesterPlan, studyEvent } from "@/db/schema"
import { expandOccurrences } from "@/lib/events/recurrence"
import type { PlannedTask } from "@/lib/plan/backwards"
import { minutesSinceMidnight } from "@/lib/plan/backwards-server"
import { resolveZone } from "@/lib/practice/day"
import { getDueCounts } from "@/lib/practice/stats"
import { getUserTimeZone, getTodayQueueWithPlan } from "@/lib/today-server"
import { addDaysToKey, dayKeyInZone, daysBetweenKeys } from "@/lib/today"
import { getUserCourses } from "./courses"

export type TodaySession = {
  id: string
  startTime: string
  durationMinutes: number
  done: boolean
  moduleId: string
  courseName: string
  semesterId: string
  /** `backwards`: a calendar block of the backwards plan (its work is also in the Today queue). */
  origin: "sessions" | "backwards"
  tasks: { id: string; title: string; done: boolean }[]
}

/** Today's planned sessions of all the user's plans, earliest first. Shared by hero and agenda. */
export const getTodaySessions = cache(
  async (userId: string, today: string): Promise<TodaySession[]> => {
    const plans = await db.query.semesterPlan.findMany({
      where: eq(semesterPlan.userId, userId),
      columns: { id: true },
    })
    if (plans.length === 0) return []
    const [dayRow] = await db
      .select({ tasks: planDay.tasks })
      .from(planDay)
      .where(and(eq(planDay.userId, userId), eq(planDay.date, today)))
    const dayTasks = (dayRow?.tasks ?? []) as PlannedTask[]
    const rows = await db.query.planSession.findMany({
      where: and(
        inArray(
          planSession.semesterPlanId,
          plans.map((p) => p.id)
        ),
        eq(planSession.date, today)
      ),
      orderBy: [asc(planSession.startTime)],
      with: {
        module: { columns: { name: true } },
        semesterPlan: { columns: { semesterId: true } },
        tasks: {
          orderBy: (task, { asc: ascFn }) => [ascFn(task.sortOrder)],
          columns: { id: true, title: true, done: true },
        },
      },
    })
    return rows.map((s) => ({
      id: s.id,
      startTime: s.startTime,
      durationMinutes: s.durationMinutes,
      done: s.done,
      moduleId: s.moduleId,
      courseName: s.module?.name ?? "",
      semesterId: s.semesterPlan.semesterId,
      origin: s.origin,
      // A calendar block of the backwards plan has no plan_task rows: its tasks are
      // that course's plan_day tasks of the day (the ones that name a topic).
      tasks:
        s.origin === "backwards"
          ? dayTasks.filter((t) => t.moduleId === s.moduleId && t.title).map((t) => ({ id: t.id, title: t.title!, done: t.done }))
          : s.tasks,
    }))
  }
)

/**
 * Everything due now: memory states of the new model plus 1.x flashcards the
 * migration has not copied yet (no overlap). Counted in SQL (decks can be huge).
 */
export const getDueCardCount = cache(async (userId: string): Promise<number> => {
  return (await getDueCounts(userId)).dueNow
})

export type TodayQueueSummary = {
  /** Minutes of the whole queue (reviews, new material, legacy cards), from real durations. */
  minutes: number
  entries: number
  reviews: number
  newItems: number
  /** Per course, nearest exam first. */
  courses: { moduleId: string | null; minutes: number; entries: number; examDate: string | null; daysToExam: number | null }[]
  /** When to start: the next open planned block of today (local "HH:mm"), else null. */
  startTarget: { time: string; moduleId: string } | null
}

/**
 * The Today queue as the dashboard needs it: minutes from the queue's own
 * duration estimates (replacing the 20-seconds-per-card heuristic) and a start
 * target from today's planned blocks.
 */
export async function getTodayQueueSummary(userId: string, opts: { now?: Date } = {}): Promise<TodayQueueSummary> {
  const now = opts.now ?? new Date()
  const queue = await getTodayQueueWithPlan(userId, { now })
  const tz = resolveZone(await getUserTimeZone(userId))
  const m = minutesSinceMidnight(now, tz)
  const nowHm = `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`
  const sessions = (await getTodaySessions(userId, queue.day)).filter((s) => !s.done)
  const next = sessions.find((s) => s.startTime >= nowHm) ?? sessions[0] ?? null
  return {
    minutes: queue.totals.minutes,
    entries: queue.totals.entries,
    reviews: queue.totals.reviews,
    newItems: queue.totals.new,
    courses: queue.groups.map((g) => ({
      moduleId: g.moduleId,
      minutes: Math.ceil(g.seconds / 60),
      entries: g.topics.reduce((sum, t) => sum + t.entries.length, 0),
      examDate: g.examDate,
      daysToExam: g.daysToExam,
    })),
    startTarget: next ? { time: next.startTime, moduleId: next.moduleId } : null,
  }
}

export type TodayAssignment = {
  id: string
  title: string
  dueDate: string
  /** Days from today: negative = overdue. */
  daysLeft: number
  moduleId: string
  courseName: string
  programId: string
}

/** Open assignments that are overdue or due within the next three days. */
export async function getDueAssignments(userId: string, today: string): Promise<TodayAssignment[]> {
  const rows = await db.query.assignment.findMany({
    where: and(
      eq(assignment.userId, userId),
      eq(assignment.status, "open"),
      lte(assignment.dueDate, addDaysToKey(today, 3))
    ),
    orderBy: [asc(assignment.dueDate)],
    columns: { id: true, title: true, dueDate: true, moduleId: true },
    limit: 20,
  })
  const courses = new Map((await getUserCourses(userId)).map((c) => [c.id, c]))
  const out: TodayAssignment[] = []
  for (const r of rows) {
    const course = courses.get(r.moduleId)
    if (!course || !r.dueDate) continue
    out.push({
      id: r.id,
      title: r.title,
      dueDate: r.dueDate,
      daysLeft: daysBetweenKeys(today, r.dueDate),
      moduleId: r.moduleId,
      courseName: course.name,
      programId: course.programId,
    })
  }
  return out
}

export type TodayEvent = {
  id: string
  title: string
  type: "exam" | "deadline" | "lecture" | "other"
  allDay: boolean
  /** ISO timestamp of this occurrence's start. */
  startsAt: string
  courseName: string | null
}

/** Calendar events that fall on the user's today (recurring ones expanded). */
export async function getTodayEvents(
  userId: string,
  today: string,
  timeZone: string | null
): Promise<TodayEvent[]> {
  // A window wider than any zone offset; the exact day is decided per occurrence below.
  const from = new Date(`${addDaysToKey(today, -1)}T00:00:00Z`)
  const to = new Date(`${addDaysToKey(today, 2)}T00:00:00Z`)
  const rows = await db.query.studyEvent.findMany({
    where: and(
      eq(studyEvent.userId, userId),
      or(
        and(gte(studyEvent.startsAt, from), lt(studyEvent.startsAt, to)),
        and(ne(studyEvent.recurrence, "none"), lt(studyEvent.startsAt, to))
      )
    ),
    columns: {
      id: true,
      title: true,
      type: true,
      startsAt: true,
      endsAt: true,
      allDay: true,
      recurrence: true,
      recurrenceUntil: true,
      recurrenceWeekdays: true,
      recurrenceInterval: true,
      skipDates: true,
    },
    with: { module: { columns: { name: true } } },
  })
  const out: TodayEvent[] = []
  for (const e of rows) {
    for (const occ of expandOccurrences(e, from, to)) {
      if (dayKeyInZone(occ.startsAt, timeZone) !== today) continue
      out.push({
        id: `${e.id}:${occ.occurrenceDate}`,
        title: e.title,
        type: e.type,
        allDay: e.allDay,
        startsAt: occ.startsAt.toISOString(),
        courseName: e.module?.name ?? null,
      })
    }
  }
  return out.sort((a, b) => {
    if (a.allDay !== b.allDay) return a.allDay ? -1 : 1
    return a.startsAt < b.startsAt ? -1 : 1
  })
}

export type PlanAttention = {
  semesterId: string
  /** A change made the plan out of date. */
  stale: boolean
  /** Past sessions that were not done and still hold open tasks. */
  missedCount: number
}

/** Plans that can be rebalanced: stale, or with sessions left over from earlier days. */
export async function getPlanAttention(userId: string, today: string): Promise<PlanAttention[]> {
  const plans = await db.query.semesterPlan.findMany({
    where: eq(semesterPlan.userId, userId),
    columns: { id: true, semesterId: true, staleAt: true },
  })
  if (plans.length === 0) return []
  const past = await db.query.planSession.findMany({
    where: and(
      inArray(
        planSession.semesterPlanId,
        plans.map((p) => p.id)
      ),
      lt(planSession.date, today),
      eq(planSession.done, false)
    ),
    columns: { id: true, semesterPlanId: true },
    with: { tasks: { columns: { done: true } } },
  })
  const missedBy = new Map<string, number>()
  for (const s of past) {
    if (s.tasks.some((t) => !t.done)) {
      missedBy.set(s.semesterPlanId, (missedBy.get(s.semesterPlanId) ?? 0) + 1)
    }
  }
  return plans
    .map((p) => ({
      semesterId: p.semesterId,
      stale: p.staleAt != null,
      missedCount: missedBy.get(p.id) ?? 0,
    }))
    .filter((p) => p.stale || p.missedCount > 0)
}
