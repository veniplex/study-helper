import "server-only"
import { and, eq, gte, sql } from "drizzle-orm"
import { db } from "@/db"
import { planDay, planMeta, userPrefs } from "@/db/schema"
import {
  generateInsightNarrative,
  type InsightFacts,
  type InsightLanguage,
  type InsightStatement,
} from "@/lib/llm/functions/insight-narrative"
import {
  getCalibrationStats,
  getDashboardStats,
  getReadinessChange,
  type CalibrationStats,
  type DashboardStats,
} from "@/lib/learning/stats-server"
import { isoWeekKey } from "@/lib/plan/scheduler"
import { localDayWindow, shiftDayKey } from "@/lib/practice/day"
import { getTopicReadiness, getUserTimeZoneSetting } from "@/lib/practice/readiness-server"
import { getDailyActivity, getDueCounts } from "@/lib/practice/stats"
import { getTodayQueueWithPlan } from "@/lib/today-server"
import { getUserCourses } from "./courses"

/**
 * GET /insights (concept 8.2): the week's statistics plus the F20 narrative.
 * The facts handed to F20 are aggregated numbers, ids and titles only (see
 * `insightFactsSchema`); no answer text is ever loaded here. Without a model
 * the narrative comes from templates, so the screen always has its three
 * statements. A model narrative is cached per user, ISO week and language and
 * regenerated at most once a day; template narratives are cheap and not stored.
 */

const MAX_COURSES = 8
const MAX_WEAK_TOPICS_COURSES = 3
const NARRATIVE_MAX_AGE_MS = 24 * 60 * 60 * 1000

/** Titles are data: one line, no control characters, bounded. */
function cleanTitle(s: string): string {
  return s.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 120)
}

export async function getInsightFacts(
  userId: string,
  opts: { language: InsightLanguage; now?: Date; stats?: DashboardStats; calibration?: CalibrationStats }
): Promise<InsightFacts> {
  const now = opts.now ?? new Date()
  const tz = await getUserTimeZoneSetting(userId)
  const win = localDayWindow(tz, now)
  const today = win.dayKey
  const weekFrom = shiftDayKey(today, -6)

  const [stats, calibration, due, queue, activity, planRows] = await Promise.all([
    opts.stats ? Promise.resolve(opts.stats) : getDashboardStats(userId),
    opts.calibration ? Promise.resolve(opts.calibration) : getCalibrationStats(userId, { days: 7, now }),
    getDueCounts(userId, { now }),
    getTodayQueueWithPlan(userId, { now }),
    getDailyActivity(userId, { from: new Date(now.getTime() - 8 * 86_400_000), timeZone: win.timeZone }),
    db.select({ date: planDay.date, planned: planDay.plannedMin, done: planDay.doneMin }).from(planDay).where(and(eq(planDay.userId, userId), gte(planDay.date, weekFrom))),
  ])
  const inWeek = activity.filter((a) => a.day >= weekFrom && a.day <= today)
  const planned = planRows.filter((r) => r.date >= weekFrom && r.date <= today)

  const courses = (await getUserCourses(userId)).filter((c) => c.status === "planned" || c.status === "active")
  const ids = courses.map((c) => c.id)
  const readiness = await getReadinessChange(userId, ids, now)

  const stored = await db.select({ data: planMeta.data }).from(planMeta).where(and(eq(planMeta.userId, userId), eq(planMeta.kind, "plan")))
  const planByModule = new Map(stored.flatMap((r) => (r.data.kind === "plan" ? r.data.courses : [])).map((c) => [c.moduleId, c]))

  const elementRows = ids.length
    ? ((await db.execute(sql`
        SELECT module_id, count(*)::int AS n FROM knowledge_element
        WHERE user_id = ${userId} AND status = 'ready' AND module_id IN (${sql.join(ids.map((i) => sql`${i}`), sql`, `)})
        GROUP BY 1
      `)) as unknown as { module_id: string; n: number }[])
    : []
  const mockRows = ids.length
    ? ((await db.execute(sql`
        SELECT module_id, count(*)::int AS n FROM mock_exam
        WHERE user_id = ${userId} AND finished_at IS NOT NULL AND module_id IN (${sql.join(ids.map((i) => sql`${i}`), sql`, `)})
        GROUP BY 1
      `)) as unknown as { module_id: string; n: number }[])
    : []
  const elements = new Map(elementRows.map((r) => [r.module_id, r.n]))
  const mocks = new Map(mockRows.map((r) => [r.module_id, r.n]))

  const dayNum = (k: string) => Math.round(Date.parse(`${k}T00:00:00Z`) / 86_400_000)
  const examOf = (c: (typeof courses)[number]) =>
    c.goals
      .filter((g) => (g.type === "exam" || g.type === "oral_exam") && g.dueDate && g.dueDate >= today)
      .map((g) => g.dueDate!)
      .sort()[0] ?? null

  const ordered = [...courses].sort((a, b) => (examOf(a) ?? "9999").localeCompare(examOf(b) ?? "9999") || (a.id < b.id ? -1 : 1)).slice(0, MAX_COURSES)
  const factCourses: InsightFacts["courses"] = []
  for (const [i, c] of ordered.entries()) {
    const exam = examOf(c)
    const topics =
      i < MAX_WEAK_TOPICS_COURSES && (elements.get(c.id) ?? 0) > 0
        ? await weakTopics(userId, c.id, now)
        : []
    const plan = planByModule.get(c.id)
    const r = readiness.get(c.id)
    factCourses.push({
      id: c.id,
      title: cleanTitle(c.name),
      examInDays: exam ? dayNum(exam) - dayNum(today) : null,
      readiness: r?.readiness == null ? null : Math.max(0, Math.min(1, r.readiness)),
      readinessChange: r?.change == null ? null : Math.max(-1, Math.min(1, r.change)),
      elements: elements.get(c.id) ?? 0,
      planStatus: plan ? (plan.status === "past" ? "none" : plan.status) : (elements.get(c.id) ?? 0) > 0 ? "none" : "legacy",
      shortfallMin: plan?.shortfall?.minutes ?? 0,
      mocksDone: mocks.get(c.id) ?? 0,
      weakTopics: topics,
    })
  }

  const wk = (() => {
    const n = dayNum(today)
    return n - ((new Date(n * 86_400_000).getUTCDay() + 6) % 7)
  })()
  return {
    language: opts.language,
    week: {
      weekStart: new Date(wk * 86_400_000).toISOString().slice(0, 10),
      activeDays: inWeek.filter((a) => a.total > 0).length,
      studyMinutes: stats.weekMinutes,
      plannedMinutes: planned.reduce((s, r) => s + r.planned, 0),
      doneMinutes: planned.reduce((s, r) => s + r.done, 0),
      reviews: inWeek.reduce((s, a) => s + a.reviews, 0),
      answers: inWeek.reduce((s, a) => s + a.answers, 0),
      streak: stats.streak,
      dueToday: due.dueToday,
      queueMinutes: queue.totals.minutes,
    },
    calibration: { sureAnswers: calibration.sureAnswers, sureWrongShare: calibration.sureWrongShare },
    courses: factCourses,
  }
}

/** The three weakest introduced topics of a course (readiness below "solid"). */
async function weakTopics(userId: string, moduleId: string, now: Date) {
  const rows = (await db.execute(sql`
    SELECT id, title FROM outline_topic
    WHERE user_id = ${userId} AND module_id = ${moduleId} AND learner_state = 'active' AND merged_into_id IS NULL
    ORDER BY sort_order, id LIMIT 40
  `)) as unknown as { id: string; title: string }[]
  const scored: { id: string; title: string; readiness: number | null }[] = []
  for (const t of rows) {
    const r = await getTopicReadiness(userId, t.id, { at: now })
    if (!r || r.introduced === 0 || r.readiness == null) continue
    scored.push({ id: t.id, title: cleanTitle(t.title), readiness: Math.max(0, Math.min(1, r.readiness)) })
  }
  return scored.sort((a, b) => a.readiness! - b.readiness! || (a.id < b.id ? -1 : 1)).slice(0, 3)
}

export type InsightsResponse = {
  stats: DashboardStats
  calibration: CalibrationStats
  facts: InsightFacts
  narrative: {
    source: "model" | "template"
    statements: InsightStatement[]
    language: InsightLanguage
    generatedAt: string
  }
}

export async function userInsightLanguage(userId: string, requested?: string | null): Promise<InsightLanguage> {
  const pick = (l: string | null | undefined): InsightLanguage | null => (l === "de" || l === "en" ? l : null)
  const fromReq = pick(requested)
  if (fromReq) return fromReq
  const [row] = await db.select({ locale: userPrefs.locale }).from(userPrefs).where(eq(userPrefs.userId, userId))
  return pick(row?.locale) ?? "en"
}

export async function getInsights(
  userId: string,
  opts: { language?: string | null; now?: Date; refresh?: boolean } = {}
): Promise<InsightsResponse> {
  const now = opts.now ?? new Date()
  const language = await userInsightLanguage(userId, opts.language)
  const [stats, calibration] = await Promise.all([getDashboardStats(userId), getCalibrationStats(userId, { days: 7, now })])
  const facts = await getInsightFacts(userId, { language, now, stats, calibration })

  const today = localDayWindow(await getUserTimeZoneSetting(userId), now).dayKey
  const key = `${isoWeekKey(today)}:${language}`
  const [cached] = await db
    .select({ data: planMeta.data })
    .from(planMeta)
    .where(and(eq(planMeta.userId, userId), eq(planMeta.kind, "insight"), eq(planMeta.key, key)))
  if (!opts.refresh && cached?.data.kind === "insight" && now.getTime() - Date.parse(cached.data.generatedAt) < NARRATIVE_MAX_AGE_MS) {
    const p = cached.data.payload as { statements: InsightStatement[] }
    return {
      stats,
      calibration,
      facts,
      narrative: { source: cached.data.source, statements: p.statements, language, generatedAt: cached.data.generatedAt },
    }
  }

  const outcome = await generateInsightNarrative(facts, { userId })
  const generatedAt = now.toISOString()
  if (outcome.source === "model") {
    const data = { kind: "insight" as const, generatedAt, source: "model" as const, payload: { statements: outcome.narrative.statements } }
    await db
      .insert(planMeta)
      .values({ userId, kind: "insight", key, data })
      .onConflictDoUpdate({ target: [planMeta.userId, planMeta.kind, planMeta.key], set: { data, updatedAt: new Date() } })
  }
  return {
    stats,
    calibration,
    facts,
    narrative: { source: outcome.source, statements: outcome.narrative.statements, language, generatedAt },
  }
}
