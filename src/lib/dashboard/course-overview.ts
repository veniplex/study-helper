import "server-only"
import { and, asc, count, eq, gte, inArray, isNotNull, lte, max, sql } from "drizzle-orm"
import { db } from "@/db"
import {
  assignment,
  deck,
  flashcard,
  material,
  planSession,
  planTask,
  quiz,
  quizAttempt,
  semesterPlan,
} from "@/db/schema"

/**
 * One loader per tile of a course overview, so the page can stream them separately and
 * the later backend (knowledge elements, per-topic readiness, session queue) replaces
 * them one at a time.
 */

export type CourseDeckDue = { id: string; name: string; due: number; total: number }

/** Decks of the course with their due and total card counts (counted in SQL). */
export async function getCourseDecks(userId: string, moduleId: string): Promise<CourseDeckDue[]> {
  const now = new Date()
  return db
    .select({
      id: deck.id,
      name: deck.name,
      due: sql<number>`count(*) filter (where ${flashcard.due} <= ${now.toISOString()}::timestamptz)`.mapWith(
        Number
      ),
      total: count(flashcard.id),
    })
    .from(deck)
    .leftJoin(flashcard, eq(flashcard.deckId, deck.id))
    .where(and(eq(deck.userId, userId), eq(deck.moduleId, moduleId)))
    .groupBy(deck.id, deck.name)
    .orderBy(asc(deck.name))
}

export type CourseMaterialsInfo = {
  total: number
  /** Not yet ready: waiting, extracting, embedding or summarizing. */
  processing: number
  failed: number
}

export async function getCourseMaterials(
  userId: string,
  moduleId: string
): Promise<CourseMaterialsInfo> {
  const rows = await db
    .select({ status: material.extractionStatus, n: count() })
    .from(material)
    .where(and(eq(material.userId, userId), eq(material.moduleId, moduleId)))
    .groupBy(material.extractionStatus)
  let total = 0
  let processing = 0
  let failed = 0
  for (const r of rows) {
    total += r.n
    if (r.status === "failed") failed += r.n
    else if (r.status !== "ready" && r.status !== "skipped") processing += r.n
  }
  return { total, processing, failed }
}

export type CourseQuizInfo = { total: number; bestScore: number | null }

/** Number of quizzes and the best finished score (0 to 100) across them. */
export async function getCourseQuizzes(userId: string, moduleId: string): Promise<CourseQuizInfo> {
  const quizzes = await db.query.quiz.findMany({
    where: and(eq(quiz.userId, userId), eq(quiz.moduleId, moduleId)),
    columns: { id: true },
  })
  if (quizzes.length === 0) return { total: 0, bestScore: null }
  const [row] = await db
    .select({ best: max(quizAttempt.score) })
    .from(quizAttempt)
    .where(
      and(
        eq(quizAttempt.userId, userId),
        isNotNull(quizAttempt.finishedAt),
        inArray(
          quizAttempt.quizId,
          quizzes.map((q) => q.id)
        )
      )
    )
  return {
    total: quizzes.length,
    bestScore: row?.best != null ? Math.round(Number(row.best)) : null,
  }
}

export type CourseAssignmentInfo = {
  open: number
  next: { id: string; title: string; dueDate: string } | null
}

/** Open assignments of the course and the one due first. */
export async function getCourseAssignments(
  userId: string,
  moduleId: string
): Promise<CourseAssignmentInfo> {
  const rows = await db.query.assignment.findMany({
    where: and(
      eq(assignment.userId, userId),
      eq(assignment.moduleId, moduleId),
      eq(assignment.status, "open")
    ),
    columns: { id: true, title: true, dueDate: true },
    orderBy: [asc(assignment.dueDate)],
  })
  const next = rows.find((r) => r.dueDate != null)
  return {
    open: rows.length,
    next: next && next.dueDate ? { id: next.id, title: next.title, dueDate: next.dueDate } : null,
  }
}

export type CoursePlanInfo = {
  tasksDone: number
  tasksTotal: number
  /** Open sessions of this course today, in minutes. */
  todayMinutes: number
  nextSession: { semesterId: string; date: string; startTime: string; minutes: number } | null
}

/**
 * Plan progress of the course. The existing plan has no learn, consolidate or simulate
 * phases (its `phase` column only orders the scheduling), so this is plain task progress
 * plus the next planned session.
 */
export async function getCoursePlan(
  moduleId: string,
  semesterId: string,
  today: string
): Promise<CoursePlanInfo> {
  const plan = await db.query.semesterPlan.findFirst({
    where: eq(semesterPlan.semesterId, semesterId),
    columns: { id: true },
  })
  const [tasks, sessions] = await Promise.all([
    db
      .select({ done: planTask.done, n: count() })
      .from(planTask)
      .where(eq(planTask.moduleId, moduleId))
      .groupBy(planTask.done),
    plan
      ? db.query.planSession.findMany({
          where: and(
            eq(planSession.semesterPlanId, plan.id),
            eq(planSession.moduleId, moduleId),
            eq(planSession.done, false),
            gte(planSession.date, today)
          ),
          orderBy: [asc(planSession.date), asc(planSession.startTime)],
          columns: { date: true, startTime: true, durationMinutes: true },
          limit: 10,
        })
      : Promise.resolve([]),
  ])
  const done = tasks.find((t) => t.done)?.n ?? 0
  const open = tasks.find((t) => !t.done)?.n ?? 0
  const next = sessions[0]
  return {
    tasksDone: done,
    tasksTotal: done + open,
    todayMinutes: sessions
      .filter((s) => s.date === today)
      .reduce((sum, s) => sum + s.durationMinutes, 0),
    nextSession: next
      ? {
          semesterId,
          date: next.date,
          startTime: next.startTime,
          minutes: next.durationMinutes,
        }
      : null,
  }
}

/** Due cards per course in one query, for the course tiles. */
export async function getDueCardsByCourse(
  userId: string,
  moduleIds: string[]
): Promise<Map<string, number>> {
  const out = new Map<string, number>()
  if (moduleIds.length === 0) return out
  const rows = await db
    .select({ moduleId: deck.moduleId, n: count() })
    .from(flashcard)
    .innerJoin(deck, eq(flashcard.deckId, deck.id))
    .where(
      and(
        eq(deck.userId, userId),
        inArray(deck.moduleId, moduleIds),
        lte(flashcard.due, new Date())
      )
    )
    .groupBy(deck.moduleId)
  for (const r of rows) if (r.moduleId) out.set(r.moduleId, r.n)
  return out
}
