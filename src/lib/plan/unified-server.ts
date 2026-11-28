import "server-only"
import { and, asc, eq, gte, inArray, lte } from "drizzle-orm"
import { db } from "@/db"
import {
  degreeProgram,
  moduleGoal,
  planDay,
  planMeta,
  planSession,
  semester,
  semesterPlan,
  studyModule,
} from "@/db/schema"
import { localDayWindow, shiftDayKey } from "@/lib/practice/day"
import { getUserTimeZoneSetting, getCourseReadiness } from "@/lib/practice/readiness-server"
import type { PlannedNew } from "@/lib/practice/today"
import type { PlannedTask } from "./backwards"
import {
  buildTimeline,
  buildUnifiedDays,
  buildWeeks,
  daysBetween,
  type LegacySessionRow,
  type ProgressInputs,
  type UnifiedCourse,
  type UnifiedPlan,
} from "./unified"

/**
 * The unified plan of a user (see unified.ts for the shape): concept courses
 * from `plan_day`, legacy courses from the 1.x sessions, one list.
 * `days` = how many days from `from` (default today) to include.
 */
export async function getUnifiedPlan(
  userId: string,
  opts: { from?: string; days?: number; semesterId?: string; now?: Date } = {}
): Promise<UnifiedPlan> {
  const win = localDayWindow(await getUserTimeZoneSetting(userId), opts.now ?? new Date())
  const today = win.dayKey
  const from = opts.from ?? today
  const to = shiftDayKey(from, Math.max(1, opts.days ?? 14) - 1)

  const modules = await db
    .select({ id: studyModule.id, name: studyModule.name, semesterId: studyModule.semesterId })
    .from(studyModule)
    .innerJoin(semester, eq(semester.id, studyModule.semesterId))
    .innerJoin(degreeProgram, eq(degreeProgram.id, semester.programId))
    .where(and(eq(degreeProgram.userId, userId), opts.semesterId ? eq(studyModule.semesterId, opts.semesterId) : undefined))
  const names = new Map(modules.map((m) => [m.id, m.name]))
  const moduleIds = modules.map((m) => m.id)
  const inScope = new Set(moduleIds)

  const [dayRows, plans, metas] = await Promise.all([
    db
      .select()
      .from(planDay)
      .where(and(eq(planDay.userId, userId), gte(planDay.date, from), lte(planDay.date, to)))
      .orderBy(asc(planDay.date)),
    db.query.semesterPlan.findMany({
      where: opts.semesterId ? and(eq(semesterPlan.userId, userId), eq(semesterPlan.semesterId, opts.semesterId)) : eq(semesterPlan.userId, userId),
      columns: { id: true },
    }),
    db.select().from(planMeta).where(and(eq(planMeta.userId, userId), eq(planMeta.kind, "plan"))),
  ])
  const sessions: LegacySessionRow[] = plans.length
    ? (
        await db.query.planSession.findMany({
          where: and(inArray(planSession.semesterPlanId, plans.map((p) => p.id)), gte(planSession.date, from), lte(planSession.date, to)),
          orderBy: [asc(planSession.date), asc(planSession.startTime)],
          with: { tasks: { orderBy: (t, { asc: a }) => [a(t.sortOrder)], columns: { id: true, title: true, done: true, source: true } } },
        })
      ).map((s) => ({
        id: s.id,
        date: s.date,
        startTime: s.startTime,
        durationMinutes: s.durationMinutes,
        done: s.done,
        moduleId: s.moduleId,
        origin: s.origin,
        tasks: s.tasks.map((t) => ({ id: t.id, title: t.title, done: t.done, sourceKind: t.source.kind })),
      }))
    : []

  const days = buildUnifiedDays({
    planDays: dayRows.map((r) => ({ date: r.date, tasks: (r.tasks as PlannedTask[]).filter((t) => inScope.has(t.moduleId)) })),
    sessions: sessions.filter((s) => inScope.has(s.moduleId)),
    courseNames: names,
  })

  // Courses: concept ones from the stored plan summary, legacy ones from their sessions and exams.
  const courses: UnifiedCourse[] = []
  let rebalance: UnifiedPlan["rebalance"] = null
  const conceptModules = new Set<string>()
  for (const m of metas) {
    if (m.data.kind !== "plan") continue
    if (opts.semesterId && m.key !== opts.semesterId) continue
    if (!rebalance || m.data.generatedAt > rebalance.at) rebalance = m.data.rebalance ?? rebalance
    for (const c of m.data.courses) {
      if (!inScope.has(c.moduleId)) continue
      conceptModules.add(c.moduleId)
      const inputs = await progressInputs(userId, c.moduleId, today, opts.now)
      courses.push({
        moduleId: c.moduleId,
        courseName: names.get(c.moduleId) ?? "",
        kind: "concept",
        examDate: c.examDate,
        daysToExam: daysBetween(today, c.examDate),
        status: c.status,
        startTarget: c.startTarget,
        phases: buildTimeline(c, inputs, today),
        plannedMin: c.plannedMin,
        shortfall: c.shortfall,
      })
    }
  }
  const legacyModules = [...new Set(sessions.filter((s) => s.origin === "sessions").map((s) => s.moduleId))].filter((id) => !conceptModules.has(id) && inScope.has(id))
  if (legacyModules.length > 0) {
    const goals = await db
      .select({ moduleId: moduleGoal.moduleId, dueDate: moduleGoal.dueDate })
      .from(moduleGoal)
      .where(and(inArray(moduleGoal.moduleId, legacyModules), inArray(moduleGoal.type, ["exam", "oral_exam"]), gte(moduleGoal.dueDate, today)))
      .orderBy(asc(moduleGoal.dueDate))
    for (const moduleId of legacyModules) {
      const exam = goals.find((g) => g.moduleId === moduleId)?.dueDate ?? null
      const mine = sessions.filter((s) => s.moduleId === moduleId && s.origin === "sessions")
      courses.push({
        moduleId,
        courseName: names.get(moduleId) ?? "",
        kind: "legacy",
        examDate: exam,
        daysToExam: exam ? daysBetween(today, exam) : null,
        status: "legacy",
        startTarget: mine[0]?.date ?? null,
        phases: [],
        plannedMin: mine.reduce((s, x) => s + x.durationMinutes, 0),
        shortfall: null,
      })
    }
  }
  courses.sort((a, b) => (a.examDate ?? "9999") .localeCompare(b.examDate ?? "9999") || (a.moduleId < b.moduleId ? -1 : 1))
  return { today, days, weeks: buildWeeks(days, from, to), courses, rebalance }
}

async function progressInputs(userId: string, moduleId: string, today: string, now?: Date): Promise<ProgressInputs> {
  const readiness = await getCourseReadiness(userId, moduleId, { at: now })
  let introducedShare = 0
  let value: number | null = null
  if (readiness?.source === "memory") {
    const s = readiness.summary
    introducedShare = s.counted > 0 ? s.introduced / s.counted : 0
    value = s.readiness
  }
  const rows = await db.select({ tasks: planDay.tasks }).from(planDay).where(eq(planDay.userId, userId))
  let doneMin = 0
  let totalMin = 0
  for (const r of rows) {
    for (const t of r.tasks as PlannedTask[]) {
      if (t.moduleId !== moduleId || t.phase !== "simulate") continue
      totalMin += t.minutes
      if (t.done) doneMin += t.minutes
    }
  }
  void today
  return { introducedShare, readiness: value, simulateDoneMin: doneMin, simulateTotalMin: totalMin }
}

/**
 * The plan's new material for the learner's local today (undone `learn_topic`
 * and `unit` tasks of `plan_day`), in the shape `getTodayQueue` takes as
 * `planned`. Reviews are not listed: the queue builds them from the due
 * memory states, the plan only reserves their time.
 */
export async function getPlannedForToday(userId: string, opts: { now?: Date } = {}): Promise<PlannedNew[]> {
  const win = localDayWindow(await getUserTimeZoneSetting(userId), opts.now ?? new Date())
  const [row] = await db
    .select({ tasks: planDay.tasks })
    .from(planDay)
    .where(and(eq(planDay.userId, userId), eq(planDay.date, win.dayKey)))
  if (!row) return []
  return (row.tasks as PlannedTask[])
    .filter((t) => !t.done && (t.type === "learn_topic" || t.type === "unit"))
    .map((t) => ({
      moduleId: t.moduleId,
      topicId: t.topicId ?? null,
      unitId: t.unitId ?? null,
      knowledgeElementId: null,
      minutes: t.minutes,
    }))
}
