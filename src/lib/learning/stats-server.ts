import "server-only"
import { and, desc, eq, inArray, isNotNull } from "drizzle-orm"
import { sql } from "drizzle-orm"
import { db } from "@/db"
import { deck, planMeta, quiz, quizAttempt, userPrefs } from "@/db/schema"
import { localDayWindow, resolveZone, shiftDayKey } from "@/lib/practice/day"
import { getCourseReadiness, getUserTimeZoneSetting } from "@/lib/practice/readiness-server"
import { getDailyActivity, getDueCounts } from "@/lib/practice/stats"
import { buildHeatmap, computeStreak, minutesLast7DaysFromDays, weekMinutesByDayFromDays, type HeatmapCell } from "./stats"

/**
 * Dashboard and course statistics on the 2.0 model. Everything is aggregated
 * in SQL (no table is loaded into memory), bucketed by the learner's local day
 * (`user_prefs.time_zone`). Activity comes from `attempt` plus the 1.x
 * `review_log` / `answer_log` rows that have no attempt yet, via
 * `getDailyActivity`; due counts from memory states plus not-yet-migrated 1.x
 * cards, via `getDueCounts`. The exported shapes are the 1.x ones.
 *
 * What counts as activity on the heatmap and for the streak, per local day:
 * card reviews (attempts on cards and 1.x review log rows), finished 1.x quiz
 * runs, logged study sessions, and answers given natively in the new model
 * (questions, unit blocks, checks; legacy answer rows are NOT counted per
 * answer, a quiz run counts once as before). For a user whose data is still all
 * 1.x this is exactly the 1.x number.
 */

export type TopModule = {
  id: string
  name: string
  icon: string | null
  color: string | null
  minutes: number
}

export type DashboardStats = {
  streak: number
  weekMinutes: number
  /** Study minutes per weekday of the current week, Monday first. */
  weekByDay: number[]
  /** Flashcard reviews in the last 7 days. */
  weekReviews: number
  heatmap: HeatmapCell[]
  dueToday: number
  avgQuizScore30d: number | null
  monthMinutes: number
  weekSessions: number
  topModule: TopModule | null
  /** Weekly study-time goal in minutes; null = none set. */
  weeklyGoalMinutes: number | null
}

const HEATMAP_WEEKS = 26
const DAY_MS = 86_400_000

type DayRow = { day: string; n: number; minutes?: number }

/** Per-local-day activity that is not a card review (see the module comment). */
async function extraActivityByDay(userId: string, since: Date, tz: string) {
  const day = (col: string) => sql.raw(`to_char((${col} AT TIME ZONE '${tz.replace(/'/g, "''")}')::date, 'YYYY-MM-DD')`)
  const [quizRuns, sessions, native] = await Promise.all([
    db.execute(sql`
      SELECT ${day("started_at")} AS day, count(*)::int AS n
      FROM quiz_attempt
      WHERE user_id = ${userId} AND finished_at IS NOT NULL AND started_at >= ${since.toISOString()}::timestamptz
      GROUP BY 1
    `) as unknown as Promise<DayRow[]>,
    db.execute(sql`
      SELECT ${day("started_at")} AS day, count(*)::int AS n, coalesce(sum(duration_minutes), 0)::int AS minutes
      FROM study_session
      WHERE user_id = ${userId} AND started_at >= ${since.toISOString()}::timestamptz
      GROUP BY 1
    `) as unknown as Promise<DayRow[]>,
    db.execute(sql`
      SELECT ${day("a.attempted_at")} AS day, count(*)::int AS n
      FROM attempt a LEFT JOIN item i ON a.owner_type = 'item' AND i.id = a.owner_id
      WHERE a.user_id = ${userId} AND a.attempted_at >= ${since.toISOString()}::timestamptz
        AND NOT (a.owner_type = 'unit' AND a.block_id IS NULL)
        AND a.idempotency_key NOT LIKE 'review_log:%' AND a.idempotency_key NOT LIKE 'answer_log:%'
        AND i.kind IS DISTINCT FROM 'card'
      GROUP BY 1
    `) as unknown as Promise<DayRow[]>,
  ])
  return { quizRuns, sessions, native }
}

export async function getDashboardStats(userId: string): Promise<DashboardStats> {
  const now = new Date()
  const timeZone = resolveZone(await getUserTimeZoneSetting(userId))
  const today = localDayWindow(timeZone, now).dayKey
  const since = new Date(now.getTime() - HEATMAP_WEEKS * 7 * DAY_MS)
  const since30 = new Date(now.getTime() - 30 * DAY_MS)
  const since7 = new Date(now.getTime() - 7 * DAY_MS)

  const [activity, extra, week, due, quizAvg, month, weekSess, topRows, prefs] = await Promise.all([
    getDailyActivity(userId, { from: since, timeZone }),
    extraActivityByDay(userId, since, timeZone),
    getDailyActivity(userId, { from: since7, timeZone }),
    getDueCounts(userId, { now }),
    db.execute(sql`
      SELECT avg(score)::float8 AS avg, count(*)::int AS n
      FROM quiz_attempt
      WHERE user_id = ${userId} AND finished_at IS NOT NULL AND started_at >= ${since30.toISOString()}::timestamptz
    `) as unknown as Promise<{ avg: number | null; n: number }[]>,
    db.execute(sql`
      SELECT coalesce(sum(duration_minutes), 0)::int AS minutes
      FROM study_session WHERE user_id = ${userId} AND started_at >= ${since30.toISOString()}::timestamptz
    `) as unknown as Promise<{ minutes: number }[]>,
    db.execute(sql`
      SELECT count(*)::int AS n FROM study_session
      WHERE user_id = ${userId} AND started_at >= ${since7.toISOString()}::timestamptz
    `) as unknown as Promise<{ n: number }[]>,
    db.execute(sql`
      SELECT s.module_id, sum(s.duration_minutes)::int AS minutes, m.name, m.icon, m.color
      FROM study_session s JOIN module m ON m.id = s.module_id
      WHERE s.user_id = ${userId} AND s.started_at >= ${since30.toISOString()}::timestamptz
      GROUP BY s.module_id, m.name, m.icon, m.color
      ORDER BY sum(s.duration_minutes) DESC, s.module_id
      LIMIT 1
    `) as unknown as Promise<{ module_id: string; minutes: number; name: string; icon: string | null; color: string | null }[]>,
    db.query.userPrefs.findFirst({ where: eq(userPrefs.userId, userId), columns: { weeklyGoalMinutes: true } }),
  ])

  const counts = new Map<string, number>()
  const add = (day: string, n: number) => counts.set(day, (counts.get(day) ?? 0) + n)
  for (const a of activity) add(a.day, a.reviews)
  for (const r of extra.quizRuns) add(r.day, r.n)
  for (const r of extra.sessions) add(r.day, r.n)
  for (const r of extra.native) add(r.day, r.n)
  const active = [...counts].filter(([, n]) => n > 0).map(([d]) => d)

  const minutesByDay = new Map(extra.sessions.map((s) => [s.day, s.minutes ?? 0]))
  const top = topRows[0]
  const avg = quizAvg[0]?.avg
  return {
    streak: computeStreak(active, today),
    weekMinutes: minutesLast7DaysFromDays(minutesByDay, today),
    weekByDay: weekMinutesByDayFromDays(minutesByDay, today),
    weekReviews: week.reduce((s, d) => s + d.reviews, 0),
    heatmap: buildHeatmap(counts, today, HEATMAP_WEEKS),
    dueToday: due.dueNow,
    avgQuizScore30d: avg == null || (quizAvg[0]?.n ?? 0) === 0 ? null : Math.round(avg),
    monthMinutes: month[0]?.minutes ?? 0,
    weekSessions: weekSess[0]?.n ?? 0,
    topModule: top ? { id: top.module_id, name: top.name, icon: top.icon, color: top.color, minutes: top.minutes } : null,
    weeklyGoalMinutes: prefs?.weeklyGoalMinutes ?? null,
  }
}

/**
 * Exam-preparedness score (0-100) per course. Courses with knowledge elements:
 * the readiness of the memory model (`getCourseReadiness`, FSRS retrievability
 * averaged over the elements). Courses without: the 1.x heuristic from the
 * latest quiz score per quiz (60%) and the share of flashcards in FSRS review
 * state (40%). null when there is no learning data yet.
 */
export async function getPreparednessByModule(
  userId: string,
  moduleIds: string[]
): Promise<Map<string, number | null>> {
  const result = new Map<string, number | null>()
  if (moduleIds.length === 0) return result
  for (const id of moduleIds) result.set(id, null)

  const legacy: string[] = []
  for (const moduleId of moduleIds) {
    const r = await getCourseReadiness(userId, moduleId)
    if (r?.source === "memory" && r.summary.readiness != null) result.set(moduleId, Math.round(r.summary.readiness * 100))
    else legacy.push(moduleId)
  }
  if (legacy.length === 0) return result

  const [quizzes, decks] = await Promise.all([
    db.query.quiz.findMany({
      where: and(eq(quiz.userId, userId), inArray(quiz.moduleId, legacy)),
      columns: { id: true, moduleId: true },
      with: {
        attempts: {
          where: (a, { isNotNull: nn }) => nn(a.finishedAt),
          orderBy: (a, { desc: d }) => [d(a.startedAt)],
          limit: 1,
          columns: { score: true },
        },
      },
    }),
    db.query.deck.findMany({
      where: and(eq(deck.userId, userId), inArray(deck.moduleId, legacy)),
      columns: { id: true, moduleId: true },
      with: { cards: { columns: { state: true } } },
    }),
  ])

  for (const moduleId of legacy) {
    const scores = quizzes
      .filter((q) => q.moduleId === moduleId && q.attempts.length > 0)
      .map((q) => Number(q.attempts[0]!.score ?? 0)) // filtered on attempts.length > 0
    const cards = decks.filter((d) => d.moduleId === moduleId).flatMap((d) => d.cards)
    const quizFactor = scores.length ? scores.reduce((a, b) => a + b, 0) / scores.length / 100 : null
    const cardFactor = cards.length ? cards.filter((c) => c.state >= 2).length / cards.length : null

    if (quizFactor == null && cardFactor == null) continue
    const parts: [number, number][] = []
    if (quizFactor != null) parts.push([quizFactor, 0.6])
    if (cardFactor != null) parts.push([cardFactor, 0.4])
    const totalWeight = parts.reduce((s, [, w]) => s + w, 0)
    const score = parts.reduce((s, [v, w]) => s + v * w, 0) / totalWeight
    result.set(moduleId, Math.round(score * 100))
  }
  return result
}

export type ModuleStats = {
  dueCards: number
  lastQuizScore: number | null
  totalMinutes: number
}

export async function getModuleStats(userId: string, moduleId: string): Promise<ModuleStats> {
  const [due, quizzes, minutes] = await Promise.all([
    getDueCounts(userId),
    db.query.quiz.findMany({ where: and(eq(quiz.userId, userId), eq(quiz.moduleId, moduleId)), columns: { id: true } }),
    db.execute(sql`
      SELECT coalesce(sum(duration_minutes), 0)::int AS minutes
      FROM study_session WHERE user_id = ${userId} AND module_id = ${moduleId}
    `) as unknown as Promise<{ minutes: number }[]>,
  ])

  let lastQuizScore: number | null = null
  if (quizzes.length > 0) {
    const lastAttempt = await db.query.quizAttempt.findFirst({
      where: and(
        eq(quizAttempt.userId, userId),
        isNotNull(quizAttempt.finishedAt),
        inArray(quizAttempt.quizId, quizzes.map((q) => q.id))
      ),
      orderBy: [desc(quizAttempt.startedAt)],
      columns: { score: true },
    })
    lastQuizScore = lastAttempt?.score != null ? Number(lastAttempt.score) : null
  }

  return {
    dueCards: due.byModule.find((m) => m.moduleId === moduleId)?.dueNow ?? 0,
    lastQuizScore,
    totalMinutes: minutes[0]?.minutes ?? 0,
  }
}

// ---- calibration and readiness over the week (additive, for Insights) -----------------

export type CalibrationStats = {
  /** Attempts where the learner said "sure". */
  sureAnswers: number
  /** Of those, how many were not fully correct. */
  sureWrong: number
  /** sureWrong / sureAnswers; null without "sure" answers. */
  sureWrongShare: number | null
}

/** Calibration of the last `days` days: the share of "sure" answers that were wrong (7.4). */
export async function getCalibrationStats(userId: string, opts: { days?: number; now?: Date } = {}): Promise<CalibrationStats> {
  const since = new Date((opts.now ?? new Date()).getTime() - (opts.days ?? 7) * DAY_MS)
  const rows = (await db.execute(sql`
    SELECT count(*)::int AS sure, count(*) FILTER (WHERE a.score < a.max_score)::int AS wrong
    FROM attempt a
    WHERE a.user_id = ${userId} AND a.confidence = 'sure' AND a.score IS NOT NULL AND a.max_score > 0
      AND a.attempted_at >= ${since.toISOString()}::timestamptz
  `)) as unknown as { sure: number; wrong: number }[]
  const sure = rows[0]?.sure ?? 0
  const wrong = rows[0]?.wrong ?? 0
  return { sureAnswers: sure, sureWrong: wrong, sureWrongShare: sure > 0 ? wrong / sure : null }
}

/**
 * Stores today's readiness per course (once per local day, idempotent) so the
 * change over the week can be shown later: past readiness cannot be recomputed
 * from the current memory states.
 */
export async function recordReadinessSnapshot(userId: string, moduleIds: string[], now: Date = new Date()): Promise<void> {
  if (moduleIds.length === 0) return
  const day = localDayWindow(await getUserTimeZoneSetting(userId), now).dayKey
  const byModule: Record<string, number | null> = {}
  for (const id of moduleIds) {
    const r = await getCourseReadiness(userId, id, { at: now })
    byModule[id] = r?.source === "memory" ? r.summary.readiness : null
  }
  await db
    .insert(planMeta)
    .values({ userId, kind: "readiness", key: day, data: { kind: "readiness", day, byModule } })
    .onConflictDoUpdate({
      target: [planMeta.userId, planMeta.kind, planMeta.key],
      set: { data: { kind: "readiness", day, byModule }, updatedAt: new Date() },
    })
}

/**
 * Readiness now and its change over the last week per course (points as a
 * 0..1 difference), from the daily snapshots; the change is null while there
 * is no snapshot from 6 to 14 days ago.
 */
export async function getReadinessChange(
  userId: string,
  moduleIds: string[],
  now: Date = new Date()
): Promise<Map<string, { readiness: number | null; change: number | null }>> {
  const day = localDayWindow(await getUserTimeZoneSetting(userId), now).dayKey
  const out = new Map<string, { readiness: number | null; change: number | null }>()
  const rows = await db
    .select({ key: planMeta.key, data: planMeta.data })
    .from(planMeta)
    .where(and(eq(planMeta.userId, userId), eq(planMeta.kind, "readiness")))
  const old = rows
    .filter((r) => r.key <= shiftDayKey(day, -6) && r.key >= shiftDayKey(day, -14))
    .sort((a, b) => (a.key < b.key ? 1 : -1))[0]
  for (const moduleId of moduleIds) {
    const r = await getCourseReadiness(userId, moduleId, { at: now })
    const readiness = r?.source === "memory" ? r.summary.readiness : null
    const before = old?.data.kind === "readiness" ? (old.data.byModule[moduleId] ?? null) : null
    out.set(moduleId, { readiness, change: readiness != null && before != null ? readiness - before : null })
  }
  return out
}
