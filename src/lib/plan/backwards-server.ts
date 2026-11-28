import "server-only"
import { and, asc, eq, gte, inArray, sql } from "drizzle-orm"
import { db } from "@/db"
import {
  moduleGoal,
  planDay,
  planMeta,
  planSession,
  semesterPlan,
  studyEvent,
  studyModule,
  type PlanMetaData,
} from "@/db/schema"
import { expandOccurrences } from "@/lib/events/recurrence"
import { localDayWindow, shiftDayKey } from "@/lib/practice/day"
import { getUserTimeZoneSetting } from "@/lib/practice/readiness-server"
import { expandAbsences } from "./absences"
import {
  planBackwards,
  type BackwardsCourse,
  type BackwardsPlan,
  type BackwardsTopic,
  type PlannedTask,
} from "./backwards"
import { freeDays, takeBlocks, type DayFree } from "./capacity"
import { fallbackEffort, type EffortTopic } from "./effort-estimate"
import { missedOf, summarizeRebalance, type PlanSnapshot, type RebalanceReason, type RebalanceSummary } from "./rebalance"
import { toHHmm } from "./scheduler"

/**
 * Server side of the backwards plan: loads the inputs of a semester's courses
 * that have a topic map with knowledge elements ("concept courses"), runs the
 * pure planner and stores the result in `plan_day` (the truth), a calendar
 * projection in `plan_session` (origin `backwards`, so the 1.x screens show it
 * unchanged) and the per-course summary in `plan_meta`.
 */

const PAST_WINDOW_DAYS = 120
const MAX_HORIZON_DAYS = 365
const DEFAULT_SECONDS_PER_REVIEW = 25

type Rows<T> = T[]
const idList = (ids: readonly string[]) => sql.join(ids.map((i) => sql`${i}`), sql`, `)

/** Minutes since local midnight of `now` in `timeZone`. */
export function minutesSinceMidnight(now: Date, timeZone: string): number {
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(now)
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? 0)
  return get("hour") * 60 + get("minute")
}

/**
 * Courses of the semester that follow the backwards plan: at least one ready
 * knowledge element in an active topic. Everything else keeps the 1.x
 * session plan.
 */
export async function getConceptModuleIds(userId: string, semesterId: string): Promise<Set<string>> {
  const rows = (await db.execute(sql`
    SELECT DISTINCT ke.module_id
    FROM knowledge_element ke
    JOIN outline_topic t ON t.id = ke.topic_id
    JOIN module m ON m.id = ke.module_id
    WHERE ke.user_id = ${userId} AND m.semester_id = ${semesterId} AND ke.status = 'ready'
      AND t.learner_state = 'active' AND t.merged_into_id IS NULL
  `)) as unknown as Rows<{ module_id: string }>
  return new Set(rows.map((r) => r.module_id))
}

type TopicRow = {
  id: string
  module_id: string
  title: string
  weight: number
  sort_order: number
  prerequisites: string[] | null
  effort_learn_min: number | null
  effort_consolidate_min: number | null
  effort_simulate_min: number | null
  total: number
  not_introduced: number
}

async function loadTopics(userId: string, moduleIds: string[]): Promise<Map<string, TopicRow[]>> {
  const rows = (await db.execute(sql`
    SELECT t.id, t.module_id, t.title, t.weight, t.sort_order, t.prerequisites,
           t.effort_learn_min, t.effort_consolidate_min, t.effort_simulate_min,
           count(ke.id) FILTER (WHERE ke.status = 'ready')::int AS total,
           count(ke.id) FILTER (WHERE ke.status = 'ready'
             AND NOT (ms.introduced_at IS NOT NULL OR coalesce(ms.reps, 0) > 0))::int AS not_introduced
    FROM outline_topic t
    LEFT JOIN knowledge_element ke ON ke.topic_id = t.id
    LEFT JOIN memory_state ms ON ms.knowledge_element_id = ke.id AND ms.user_id = ${userId}
    WHERE t.user_id = ${userId} AND t.module_id IN (${idList(moduleIds)})
      AND t.learner_state = 'active' AND t.merged_into_id IS NULL
    GROUP BY t.id
    ORDER BY t.sort_order, t.created_at, t.id
  `)) as unknown as Rows<TopicRow>
  const by = new Map<string, TopicRow[]>()
  for (const r of rows) by.set(r.module_id, [...(by.get(r.module_id) ?? []), r])
  return by
}

/** Element counts of topics by type and difficulty, for the formula. */
export async function loadEffortTopics(userId: string, topicIds: string[]): Promise<Map<string, EffortTopic>> {
  const out = new Map<string, EffortTopic>()
  if (topicIds.length === 0) return out
  const rows = (await db.execute(sql`
    SELECT ke.topic_id, ke.type, ke.difficulty, count(*)::int AS n
    FROM knowledge_element ke
    WHERE ke.user_id = ${userId} AND ke.topic_id IN (${idList(topicIds)}) AND ke.status = 'ready'
    GROUP BY 1, 2, 3
  `)) as unknown as Rows<{ topic_id: string; type: string; difficulty: number | null; n: number }>
  const topics = (await db.execute(sql`
    SELECT id, effort_learn_min AS l, effort_consolidate_min AS c, effort_simulate_min AS s
    FROM outline_topic WHERE id IN (${idList(topicIds)})
  `)) as unknown as Rows<{ id: string; l: number | null; c: number | null; s: number | null }>
  for (const t of topics) {
    out.set(t.id, {
      id: t.id,
      byType: {},
      difficulty: { counts: [0, 0, 0, 0, 0], unrated: 0 },
      current: t.l == null && t.c == null && t.s == null ? null : { learn: t.l ?? 0, consolidate: t.c ?? 0, simulate: t.s ?? 0 },
    })
  }
  for (const r of rows) {
    const t = out.get(r.topic_id)
    if (!t) continue
    const type = r.type as keyof EffortTopic["byType"]
    t.byType[type] = (t.byType[type] ?? 0) + r.n
    if (r.difficulty == null || r.difficulty < 1 || r.difficulty > 5) t.difficulty.unrated += r.n
    else t.difficulty.counts[r.difficulty - 1]! += r.n
  }
  return out
}

async function secondsPerReview(userId: string, now: Date): Promise<number> {
  const since = new Date(now.getTime() - 90 * 86_400_000)
  const rows = (await db.execute(sql`
    SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY a.duration_ms) AS median, count(*)::int AS n
    FROM attempt a
    WHERE a.user_id = ${userId} AND a.attempted_at >= ${since.toISOString()}::timestamptz
      AND a.duration_ms > 0 AND a.duration_ms <= 600000
  `)) as unknown as Rows<{ median: number | null; n: number }>
  const r = rows[0]
  if (!r || r.n < 20 || r.median == null) return DEFAULT_SECONDS_PER_REVIEW
  return Math.min(120, Math.max(10, Math.round(Number(r.median) / 1000)))
}

async function dueCountsByModule(userId: string, moduleIds: string[], tz: string): Promise<Map<string, Record<string, number>>> {
  const rows = (await db.execute(sql`
    SELECT ke.module_id, to_char((ms.due AT TIME ZONE ${tz})::date, 'YYYY-MM-DD') AS day, count(*)::int AS n
    FROM memory_state ms JOIN knowledge_element ke ON ke.id = ms.knowledge_element_id
    WHERE ms.user_id = ${userId} AND ke.module_id IN (${idList(moduleIds)}) AND ke.status = 'ready'
      AND (ms.state <> 0 OR ke.origin = 'legacy')
    GROUP BY 1, 2
  `)) as unknown as Rows<{ module_id: string; day: string; n: number }>
  const by = new Map<string, Record<string, number>>()
  for (const r of rows) {
    const m = by.get(r.module_id) ?? {}
    m[r.day] = (m[r.day] ?? 0) + r.n
    by.set(r.module_id, m)
  }
  return by
}

export type ConceptPlanSkip = { moduleId: string; reason: "no_exam" | "no_topics" }

export type GeneratePlanResult =
  | {
      ok: true
      plan: BackwardsPlan
      rebalance: RebalanceSummary
      conceptModuleIds: string[]
      skipped: ConceptPlanSkip[]
      today: string
    }
  | { ok: false; reason: "no_availability" | "no_concept_courses"; conceptModuleIds: string[] }

/**
 * (Re)computes the backwards plan of a semester from the learner's local today
 * on. Idempotent: same inputs, same rows. Done work is kept; past days are
 * never touched; days from today are rewritten.
 */
export async function generateConceptPlan(
  userId: string,
  semesterId: string,
  opts: { now?: Date; reason?: RebalanceReason } = {}
): Promise<GeneratePlanResult> {
  const now = opts.now ?? new Date()
  const conceptIds = [...(await getConceptModuleIds(userId, semesterId))].sort()
  if (conceptIds.length === 0) return { ok: false, reason: "no_concept_courses", conceptModuleIds: [] }

  const [plan] = await db.select().from(semesterPlan).where(eq(semesterPlan.semesterId, semesterId))
  if (!plan || (plan.availability.weekly?.length ?? 0) === 0) {
    return { ok: false, reason: "no_availability", conceptModuleIds: conceptIds }
  }

  const win = localDayWindow(await getUserTimeZoneSetting(userId), now)
  const today = win.dayKey
  const tz = win.timeZone

  // Exams: the nearest upcoming exam per concept course.
  const goals = await db
    .select({ id: moduleGoal.id, moduleId: moduleGoal.moduleId, dueDate: moduleGoal.dueDate, format: moduleGoal.format, durationMin: moduleGoal.durationMin, type: moduleGoal.type })
    .from(moduleGoal)
    .where(and(inArray(moduleGoal.moduleId, conceptIds), inArray(moduleGoal.type, ["exam", "oral_exam"]), gte(moduleGoal.dueDate, today)))
    .orderBy(asc(moduleGoal.dueDate), asc(moduleGoal.id))
  const examByModule = new Map<string, (typeof goals)[number]>()
  for (const g of goals) if (g.dueDate && !examByModule.has(g.moduleId)) examByModule.set(g.moduleId, g)

  const topicsByModule = await loadTopics(userId, conceptIds)
  const effortTopics = await loadEffortTopics(userId, [...topicsByModule.values()].flat().map((t) => t.id))

  // Existing plan days of the user: kept (done) work, done learn minutes, the "before" snapshot.
  const sinceKey = shiftDayKey(today, -PAST_WINDOW_DAYS)
  const existingRows = await db
    .select()
    .from(planDay)
    .where(and(eq(planDay.userId, userId), gte(planDay.date, sinceKey)))
    .orderBy(asc(planDay.date))
  const semModules = (await db.select({ id: studyModule.id }).from(studyModule).where(eq(studyModule.semesterId, semesterId))).map((m) => m.id)
  const inSemester = new Set(semModules)
  const doneLearn = new Map<string, number>()
  const kept: PlannedTask[] = []
  const beforeDays: { date: string; minutes: number }[] = []
  const beforeTopics = new Set<string>()
  for (const row of existingRows) {
    const mine = row.tasks.filter((t) => inSemester.has(t.moduleId))
    for (const t of mine as PlannedTask[]) {
      if (t.done && t.type === "learn_topic" && t.topicId) doneLearn.set(`${t.moduleId}:${t.topicId}`, (doneLearn.get(`${t.moduleId}:${t.topicId}`) ?? 0) + t.minutes)
      if (row.date >= today) {
        if (t.done) kept.push({ ...t })
        else if (t.type === "learn_topic" && t.topicId) beforeTopics.add(`${t.moduleId}:${t.topicId}`)
      }
    }
    if (row.date >= today) {
      const open = (mine as PlannedTask[]).filter((t) => !t.done).reduce((s, t) => s + t.minutes, 0)
      if (open > 0) beforeDays.push({ date: row.date, minutes: open })
    }
  }
  const [prevMeta] = await db
    .select()
    .from(planMeta)
    .where(and(eq(planMeta.userId, userId), eq(planMeta.kind, "plan"), eq(planMeta.key, semesterId)))
  const prevData = prevMeta?.data.kind === "plan" ? prevMeta.data : null
  const before: PlanSnapshot | null = prevData
    ? {
        days: beforeDays,
        learnTopics: [...beforeTopics].sort(),
        exams: Object.fromEntries(prevData.courses.map((c) => [c.moduleId, c.examDate])),
      }
    : null

  const sPerReview = await secondsPerReview(userId, now)
  const dues = await dueCountsByModule(userId, conceptIds, tz)

  const courses: BackwardsCourse[] = []
  const skipped: ConceptPlanSkip[] = []
  for (const moduleId of conceptIds) {
    const exam = examByModule.get(moduleId)
    const rows = topicsByModule.get(moduleId) ?? []
    if (!exam?.dueDate) {
      skipped.push({ moduleId, reason: "no_exam" })
      continue
    }
    if (rows.length === 0) {
      skipped.push({ moduleId, reason: "no_topics" })
      continue
    }
    const topics: BackwardsTopic[] = rows.map((r, i) => {
      const eff = r.effort_learn_min == null && r.effort_simulate_min == null
        ? fallbackEffort(effortTopics.get(r.id) ?? { id: r.id, byType: {}, difficulty: { counts: [0, 0, 0, 0, 0], unrated: 0 }, current: null })
        : { learn: r.effort_learn_min ?? 0, consolidate: r.effort_consolidate_min ?? 0, simulate: r.effort_simulate_min ?? 0 }
      const share = r.total > 0 ? r.not_introduced / r.total : 0
      const remaining = Math.max(0, Math.round(eff.learn * share) - (doneLearn.get(`${moduleId}:${r.id}`) ?? 0))
      return {
        id: r.id,
        title: r.title,
        weight: r.weight,
        prerequisites: r.prerequisites ?? [],
        order: i,
        learnMin: remaining,
        simulateMin: eff.simulate,
        elementsToIntroduce: r.not_introduced,
      }
    })
    courses.push({
      moduleId,
      goalId: exam.id,
      examDate: exam.dueDate,
      format: exam.format ?? (exam.type === "oral_exam" ? "oral" : null),
      mockMinutes: exam.durationMin ?? null,
      topics,
      dueCounts: dues.get(moduleId) ?? {},
      secondsPerReview: sPerReview,
    })
  }

  // Capacity: availability minus blackouts, busy calendar time and fixed sessions.
  const lastExam = courses.reduce((m, c) => (c.examDate > m ? c.examDate : m), today)
  const cap = shiftDayKey(today, MAX_HORIZON_DAYS)
  const end = lastExam > cap ? cap : shiftDayKey(lastExam, -1)
  const horizonDate = new Date(`${end >= today ? end : today}T23:59:59`)
  const blocked = expandAbsences(plan.availability, new Date(`${today}T00:00:00`), horizonDate).map((w) => ({ date: w.date, from: w.from, to: w.to }))
  const events = await db.query.studyEvent.findMany({
    where: eq(studyEvent.userId, userId),
    columns: { startsAt: true, endsAt: true, allDay: true, recurrence: true, recurrenceUntil: true, recurrenceWeekdays: true, recurrenceInterval: true, skipDates: true },
  })
  const busy: { date: string; from: string; to: string }[] = []
  for (const e of events) {
    for (const o of expandOccurrences(e, new Date(`${today}T00:00:00`), horizonDate)) {
      if (e.allDay) blocked.push({ date: o.occurrenceDate, from: null, to: null })
      else {
        const endAt = o.endsAt ?? new Date(o.startsAt.getTime() + 60 * 60000)
        const pad = (n: number) => String(n).padStart(2, "0")
        busy.push({ date: o.occurrenceDate, from: `${pad(o.startsAt.getHours())}:${pad(o.startsAt.getMinutes())}`, to: `${pad(endAt.getHours())}:${pad(endAt.getMinutes())}` })
      }
    }
  }
  const sessionsFrom = await db
    .select({ date: planSession.date, startTime: planSession.startTime, durationMinutes: planSession.durationMinutes, pinned: planSession.pinned, done: planSession.done, origin: planSession.origin })
    .from(planSession)
    .where(and(eq(planSession.semesterPlanId, plan.id), gte(planSession.date, today)))
  // Fixed blocks: pinned sessions, and done 1.x sessions. Backwards blocks are regenerated.
  const pinned = sessionsFrom.filter((s) => s.pinned || (s.done && s.origin === "sessions")).map((s) => ({ date: s.date, startTime: s.startTime, durationMinutes: s.durationMinutes }))
  const weekOverrides = plan.weekOverrides
    ? Object.fromEntries(Object.entries(plan.weekOverrides).map(([w, h]) => [w, Number(h) * 60]))
    : undefined
  const free: DayFree[] =
    end >= today
      ? freeDays({ today, end, weekly: plan.availability.weekly ?? [], blocked, busy, pinned, weekOverrides, nowMinutes: minutesSinceMidnight(now, tz) })
      : []

  const result = planBackwards({
    today,
    days: free.map((d) => ({ date: d.date, minutes: d.minutes })),
    courses,
    kept,
  })

  const missed = missedOf(
    existingRows.filter((r) => r.date < today && r.date >= shiftDayKey(today, -14)).map((r) => {
      const mine = (r.tasks as PlannedTask[]).filter((t) => inSemester.has(t.moduleId))
      return { date: r.date, plannedMin: mine.reduce((s, t) => s + t.minutes, 0), doneMin: mine.filter((t) => t.done).reduce((s, t) => s + t.minutes, 0) }
    }),
    today
  )
  const reason = opts.reason ?? (missed.missedDays > 0 ? "missed_days" : "manual")
  const summary = summarizeRebalance({ before, after: result, from: today, at: now, reason, ...missed })

  await db.transaction(async (tx) => {
    // plan_day: replace this semester's tasks from today on, keep everyone else's.
    const futureRows = existingRows.filter((r) => r.date >= today)
    const byDate = new Map<string, PlannedTask[]>()
    for (const r of futureRows) {
      const others = (r.tasks as PlannedTask[]).filter((t) => !inSemester.has(t.moduleId))
      if (others.length > 0) byDate.set(r.date, others)
    }
    for (const d of result.days) byDate.set(d.date, [...(byDate.get(d.date) ?? []), ...d.tasks])
    const dates = [...byDate.keys()].sort()
    for (const date of dates) {
      const tasks = byDate.get(date)!
      const plannedMin = tasks.reduce((s, t) => s + t.minutes, 0)
      const doneMin = tasks.filter((t) => t.done).reduce((s, t) => s + t.minutes, 0)
      await tx
        .insert(planDay)
        .values({ userId, date, tasks, plannedMin, doneMin })
        .onConflictDoUpdate({ target: [planDay.userId, planDay.date], set: { tasks, plannedMin, doneMin, updatedAt: new Date() } })
    }
    const emptied = futureRows.filter((r) => !byDate.has(r.date)).map((r) => r.id)
    if (emptied.length > 0) await tx.delete(planDay).where(inArray(planDay.id, emptied))

    // plan_session projection (calendar blocks).
    await tx
      .delete(planSession)
      .where(and(eq(planSession.semesterPlanId, plan.id), eq(planSession.origin, "backwards"), eq(planSession.pinned, false), gte(planSession.date, today)))
    const freeByDate = new Map(free.map((d) => [d.date, d.intervals.map((i) => ({ ...i }))]))
    for (const d of result.days) {
      const intervals = freeByDate.get(d.date) ?? []
      const byModule = new Map<string, PlannedTask[]>()
      for (const t of d.tasks) if (inSemester.has(t.moduleId)) byModule.set(t.moduleId, [...(byModule.get(t.moduleId) ?? []), t])
      for (const [moduleId, tasks] of [...byModule.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
        const minutes = tasks.reduce((s, t) => s + t.minutes, 0)
        if (minutes <= 0) continue
        const allDone = tasks.every((t) => t.done)
        const kind = tasks.some((t) => t.type === "learn_topic") ? "study" : tasks.every((t) => t.type === "review") ? "cards" : "review"
        const blocks = takeBlocks(intervals, minutes)
        // A day with no free interval left still shows the work (at the start of the first window).
        const placed = blocks.length > 0 ? blocks : [{ start: 8 * 60, minutes }]
        for (const b of placed) {
          await tx.insert(planSession).values({
            semesterPlanId: plan.id,
            moduleId,
            date: d.date,
            startTime: toHHmm(b.start),
            durationMinutes: b.minutes,
            kind,
            origin: "backwards",
            done: allDone,
          })
        }
      }
    }

    const meta: PlanMetaData = {
      kind: "plan",
      generatedAt: now.toISOString(),
      today,
      courses: result.courses,
      rebalance: summary.changed || !prevData ? summary : prevData.rebalance,
    }
    await tx
      .insert(planMeta)
      .values({ userId, kind: "plan", key: semesterId, data: meta })
      .onConflictDoUpdate({ target: [planMeta.userId, planMeta.kind, planMeta.key], set: { data: meta, updatedAt: new Date() } })
  })

  return { ok: true, plan: result, rebalance: summary, conceptModuleIds: conceptIds, skipped, today }
}

/**
 * Check-off of planned tasks: marks tasks of one plan day done (or not done)
 * and keeps `done_min` and the calendar projection in step. `taskIds` null =
 * every task of `moduleId` that day (a calendar block of that course).
 */
export async function setPlanDayTasksDone(
  userId: string,
  date: string,
  sel: { taskIds: string[] } | { moduleId: string },
  done: boolean
): Promise<{ updated: number }> {
  return db.transaction(async (tx) => {
    const [row] = await tx
      .select()
      .from(planDay)
      .where(and(eq(planDay.userId, userId), eq(planDay.date, date)))
      .for("update")
    if (!row) return { updated: 0 }
    let updated = 0
    const tasks = row.tasks.map((t) => {
      const hit = "taskIds" in sel ? sel.taskIds.includes(t.id) : t.moduleId === sel.moduleId
      if (!hit || t.done === done) return t
      updated++
      return { ...t, done }
    })
    if (updated === 0) return { updated }
    const doneMin = tasks.filter((t) => t.done).reduce((s, t) => s + t.minutes, 0)
    await tx.update(planDay).set({ tasks, doneMin, updatedAt: new Date() }).where(eq(planDay.id, row.id))
    // Calendar blocks of the touched courses follow their tasks.
    const touched = [...new Set(tasks.filter((t) => ("taskIds" in sel ? sel.taskIds.includes(t.id) : t.moduleId === sel.moduleId)).map((t) => t.moduleId))]
    for (const moduleId of touched) {
      const allDone = tasks.filter((t) => t.moduleId === moduleId).every((t) => t.done)
      await tx
        .update(planSession)
        .set({ done: allDone })
        .where(and(eq(planSession.moduleId, moduleId), eq(planSession.date, date), eq(planSession.origin, "backwards")))
    }
    return { updated }
  })
}
