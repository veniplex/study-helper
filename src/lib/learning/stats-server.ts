import "server-only"
import { and, count, desc, eq, gte, inArray, isNotNull, lte } from "drizzle-orm"
import { db } from "@/db"
import {
  deck,
  flashcard,
  quiz,
  quizAttempt,
  reviewLog,
  studyModule,
  studySession,
  userPrefs,
} from "@/db/schema"
import {
  buildHeatmap,
  computeStreak,
  countByDay,
  mergeDayCounts,
  minutesLast7Days,
  weekMinutesByDay,
  type HeatmapCell,
} from "./stats"
import { dayKeyInZone } from "@/lib/today"
import { getUserTimeZone } from "@/lib/today-server"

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

export async function getDashboardStats(userId: string): Promise<DashboardStats> {
  // Days are the user's own (user_prefs.time_zone), not the server's.
  const timeZone = await getUserTimeZone(userId)
  const keyOf = (d: Date) => dayKeyInZone(d, timeZone)
  const now = new Date()
  const since = new Date()
  since.setDate(since.getDate() - HEATMAP_WEEKS * 7)
  const since30 = new Date(now)
  since30.setDate(since30.getDate() - 30)
  const since7 = new Date(now)
  since7.setDate(since7.getDate() - 7)

  const [reviews, attempts, sessions, attempts30, dueTodayRows, prefs] = await Promise.all([
    db.query.reviewLog.findMany({
      where: and(eq(reviewLog.userId, userId), gte(reviewLog.reviewedAt, since)),
      columns: { reviewedAt: true },
    }),
    db.query.quizAttempt.findMany({
      where: and(
        eq(quizAttempt.userId, userId),
        isNotNull(quizAttempt.finishedAt),
        gte(quizAttempt.startedAt, since)
      ),
      columns: { startedAt: true },
    }),
    db.query.studySession.findMany({
      where: and(eq(studySession.userId, userId), gte(studySession.startedAt, since)),
      columns: { startedAt: true, durationMinutes: true, moduleId: true },
    }),
    db.query.quizAttempt.findMany({
      where: and(
        eq(quizAttempt.userId, userId),
        isNotNull(quizAttempt.finishedAt),
        gte(quizAttempt.startedAt, since30)
      ),
      columns: { score: true },
    }),
    db
      .select({ value: count() })
      .from(flashcard)
      .innerJoin(deck, eq(flashcard.deckId, deck.id))
      .where(and(eq(deck.userId, userId), lte(flashcard.due, now))),
    db.query.userPrefs.findFirst({
      where: eq(userPrefs.userId, userId),
      columns: { weeklyGoalMinutes: true },
    }),
  ])

  const counts = mergeDayCounts(
    countByDay(
      reviews.map((r) => r.reviewedAt),
      keyOf
    ),
    countByDay(
      attempts.map((a) => a.startedAt),
      keyOf
    ),
    countByDay(
      sessions.map((s) => s.startedAt),
      keyOf
    )
  )
  const today = keyOf(now)
  const dueToday = dueTodayRows[0]?.value ?? 0

  // Average quiz score (last 30 days).
  const scores = attempts30.map((a) => Number(a.score ?? 0))
  const avgQuizScore30d = scores.length
    ? Math.round(scores.reduce((s, v) => s + v, 0) / scores.length)
    : null

  // Study minutes and sessions in the recent windows.
  const monthMinutes = sessions
    .filter((s) => s.startedAt >= since30)
    .reduce((sum, s) => sum + s.durationMinutes, 0)
  const weekSessions = sessions.filter((s) => s.startedAt >= since7).length

  // Top module by study minutes (last 30 days).
  const byModule = new Map<string, number>()
  for (const s of sessions) {
    if (!s.moduleId || s.startedAt < since30) continue
    byModule.set(s.moduleId, (byModule.get(s.moduleId) ?? 0) + s.durationMinutes)
  }
  let topModule: TopModule | null = null
  if (byModule.size > 0) {
    // byModule.size > 0 checked above, so the sorted list has a first entry.
    const [topId, minutes] = [...byModule.entries()].sort((a, b) => b[1]! - a[1]!)[0]!
    const mod = await db.query.studyModule.findFirst({
      where: eq(studyModule.id, topId),
      columns: { id: true, name: true, icon: true, color: true },
    })
    if (mod) topModule = { ...mod, minutes }
  }

  return {
    streak: computeStreak(counts.keys(), today),
    weekMinutes: minutesLast7Days(sessions, today, keyOf),
    weekByDay: weekMinutesByDay(sessions, today, keyOf),
    weekReviews: reviews.filter((r) => r.reviewedAt >= since7).length,
    heatmap: buildHeatmap(counts, today, HEATMAP_WEEKS),
    dueToday,
    avgQuizScore30d,
    monthMinutes,
    weekSessions,
    topModule,
    weeklyGoalMinutes: prefs?.weeklyGoalMinutes ?? null,
  }
}

/**
 * Heuristic exam-preparedness score (0–100) per module, from the latest quiz
 * score per quiz (60%) and the share of flashcards in FSRS review state (40%).
 * null when there is no learning data yet.
 */
export async function getPreparednessByModule(
  userId: string,
  moduleIds: string[]
): Promise<Map<string, number | null>> {
  const result = new Map<string, number | null>()
  if (moduleIds.length === 0) return result
  for (const id of moduleIds) result.set(id, null)

  const [quizzes, decks] = await Promise.all([
    db.query.quiz.findMany({
      where: and(eq(quiz.userId, userId), inArray(quiz.moduleId, moduleIds)),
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
      where: and(eq(deck.userId, userId), inArray(deck.moduleId, moduleIds)),
      columns: { id: true, moduleId: true },
      with: { cards: { columns: { state: true } } },
    }),
  ])

  for (const moduleId of moduleIds) {
    const scores = quizzes
      .filter((q) => q.moduleId === moduleId && q.attempts.length > 0)
      .map((q) => Number(q.attempts[0]!.score ?? 0)) // filtered on attempts.length > 0
    const cards = decks.filter((d) => d.moduleId === moduleId).flatMap((d) => d.cards)
    const quizFactor = scores.length
      ? scores.reduce((a, b) => a + b, 0) / scores.length / 100
      : null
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
  const decks = await db.query.deck.findMany({
    where: and(eq(deck.userId, userId), eq(deck.moduleId, moduleId)),
    columns: { id: true },
  })
  const deckIds = decks.map((d) => d.id)

  const now = new Date()
  const [dueRows, quizzes, sessions] = await Promise.all([
    // Counted in SQL: imported Anki decks can hold tens of thousands of cards,
    // and only the number of due ones is used.
    deckIds.length === 0
      ? Promise.resolve([])
      : db
          .select({ value: count() })
          .from(flashcard)
          .where(and(inArray(flashcard.deckId, deckIds), lte(flashcard.due, now))),
    db.query.quiz.findMany({
      where: and(eq(quiz.userId, userId), eq(quiz.moduleId, moduleId)),
      columns: { id: true },
    }),
    db.query.studySession.findMany({
      where: and(eq(studySession.userId, userId), eq(studySession.moduleId, moduleId)),
      columns: { durationMinutes: true },
    }),
  ])

  let lastQuizScore: number | null = null
  if (quizzes.length > 0) {
    const lastAttempt = await db.query.quizAttempt.findFirst({
      where: and(
        eq(quizAttempt.userId, userId),
        isNotNull(quizAttempt.finishedAt),
        inArray(
          quizAttempt.quizId,
          quizzes.map((q) => q.id)
        )
      ),
      orderBy: [desc(quizAttempt.startedAt)],
      columns: { score: true },
    })
    lastQuizScore = lastAttempt?.score != null ? Number(lastAttempt.score) : null
  }

  return {
    dueCards: dueRows[0]?.value ?? 0,
    lastQuizScore,
    totalMinutes: sessions.reduce((sum, s) => sum + s.durationMinutes, 0),
  }
}
