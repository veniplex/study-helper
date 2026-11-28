import "server-only"
import { and, eq, sql } from "drizzle-orm"
import { db } from "@/db"
import {
  degreeProgram,
  knowledgeElement,
  memoryState,
  moduleGoal,
  outlineTopic,
  planTask,
  semester,
  semesterPlan,
  studyModule,
  userPrefs,
} from "@/db/schema"
import { expandAbsences } from "@/lib/plan/absences"
import { capacityMinutes } from "@/lib/plan/readiness"
import { localDayKey, startOfLocalDay } from "./day"
import {
  courseReadiness,
  topicReadiness,
  type CourseReadiness,
  type ReadinessElement,
  type ReadinessSummary,
} from "./readiness"

/** The user's IANA zone (null = server zone). */
export async function getUserTimeZoneSetting(userId: string): Promise<string | null> {
  const [row] = await db
    .select({ tz: userPrefs.timeZone })
    .from(userPrefs)
    .where(eq(userPrefs.userId, userId))
  return row?.tz ?? null
}

/**
 * Elements of a module (or topic) with their memory state and the dispute
 * flag: the newest grading of any attempt on the element (directly, or on an
 * item linked to it) is disputed.
 */
async function loadElements(
  userId: string,
  where: { moduleId: string } | { topicId: string }
): Promise<ReadinessElement[]> {
  const filter =
    "moduleId" in where ? eq(knowledgeElement.moduleId, where.moduleId) : eq(knowledgeElement.topicId, where.topicId)
  const rows = await db
    .select({
      id: knowledgeElement.id,
      topicId: knowledgeElement.topicId,
      moduleId: knowledgeElement.moduleId,
      origin: knowledgeElement.origin,
      status: knowledgeElement.status,
      difficulty: knowledgeElement.difficulty,
      mState: memoryState.state,
      mStability: memoryState.stability,
      mReps: memoryState.reps,
      mLastReview: memoryState.lastReview,
      mIntroducedAt: memoryState.introducedAt,
      mId: memoryState.id,
      disputed: sql<boolean>`EXISTS (
        SELECT 1 FROM attempt a
        JOIN LATERAL (
          SELECT g.disputed FROM grading g WHERE g.attempt_id = a.id
          ORDER BY g.created_at DESC, g.id DESC LIMIT 1
        ) ng ON true
        WHERE a.user_id = ${knowledgeElement.userId} AND ng.disputed
          AND (a.knowledge_element_id = ${knowledgeElement.id}
               OR (a.owner_type = 'item' AND a.owner_id IN (
                     SELECT ie.item_id FROM item_element ie WHERE ie.knowledge_element_id = ${knowledgeElement.id})))
      )`,
    })
    .from(knowledgeElement)
    .leftJoin(
      memoryState,
      and(eq(memoryState.knowledgeElementId, knowledgeElement.id), eq(memoryState.userId, userId))
    )
    .where(and(eq(knowledgeElement.userId, userId), filter))
  return rows.map((r) => ({
    id: r.id,
    topicId: r.topicId,
    moduleId: r.moduleId,
    origin: r.origin,
    status: r.status,
    difficulty: r.difficulty,
    disputed: r.disputed,
    memory:
      r.mId == null
        ? null
        : {
            state: r.mState!,
            stability: r.mStability!,
            reps: r.mReps!,
            lastReview: r.mLastReview,
            introducedAt: r.mIntroducedAt,
          },
  }))
}

async function ownedModule(userId: string, moduleId: string) {
  const [row] = await db
    .select({ id: studyModule.id, semesterId: studyModule.semesterId })
    .from(studyModule)
    .innerJoin(semester, eq(semester.id, studyModule.semesterId))
    .innerJoin(degreeProgram, eq(degreeProgram.id, semester.programId))
    .where(and(eq(studyModule.id, moduleId), eq(degreeProgram.userId, userId)))
  return row ?? null
}

/** 1.x plan inputs for the capacity fallback (open task minutes vs. capacity until the exam). */
async function capacityInputs(moduleId: string, semesterId: string, today: string, examDate: string | null) {
  if (!examDate || examDate <= today) return null
  const [plan] = await db
    .select({ availability: semesterPlan.availability })
    .from(semesterPlan)
    .where(eq(semesterPlan.semesterId, semesterId))
  if (!plan || (plan.availability.weekly?.length ?? 0) === 0) return null
  const [open] = await db
    .select({ minutes: sql<number>`coalesce(sum(${planTask.estimatedMinutes}), 0)::int` })
    .from(planTask)
    .where(and(eq(planTask.moduleId, moduleId), eq(planTask.done, false)))
  const blocked = expandAbsences(
    plan.availability,
    new Date(`${today}T00:00:00`),
    new Date(`${examDate}T00:00:00`)
  ).map((w) => ({ date: w.date, from: w.from, to: w.to }))
  return {
    remainingMinutes: open?.minutes ?? 0,
    capacityMinutes: capacityMinutes({ today, examDate, weekly: plan.availability.weekly, blocked }),
  }
}

async function nextExamDate(moduleId: string, today: string): Promise<string | null> {
  const [row] = await db
    .select({ due: sql<string | null>`min(${moduleGoal.dueDate})::text` })
    .from(moduleGoal)
    .where(and(eq(moduleGoal.moduleId, moduleId), sql`${moduleGoal.dueDate} >= ${today}::date`))
  return row?.due ?? null
}

/** Current readiness of a course (all its elements, legacy ones included). */
export async function getCourseReadiness(
  userId: string,
  moduleId: string,
  opts: { at?: Date; weightByDifficulty?: boolean } = {}
): Promise<CourseReadiness | null> {
  const mod = await ownedModule(userId, moduleId)
  if (!mod) return null
  const at = opts.at ?? new Date()
  const elements = await loadElements(userId, { moduleId })
  if (elements.length > 0) return courseReadiness(elements, at, null, opts)
  const tz = await getUserTimeZoneSetting(userId)
  const today = localDayKey(at, tz)
  return courseReadiness([], at, await capacityInputs(moduleId, mod.semesterId, today, await nextExamDate(moduleId, today)))
}

/** Readiness and status of one topic. */
export async function getTopicReadiness(
  userId: string,
  topicId: string,
  opts: { at?: Date; weightByDifficulty?: boolean } = {}
): Promise<ReadinessSummary | null> {
  const [topic] = await db
    .select({ id: outlineTopic.id, status: outlineTopic.status })
    .from(outlineTopic)
    .where(and(eq(outlineTopic.id, topicId), eq(outlineTopic.userId, userId)))
  if (!topic) return null
  const elements = await loadElements(userId, { topicId })
  return topicReadiness(topic, elements, opts.at ?? new Date(), opts)
}

/**
 * "Ready by the exam": the course's readiness projected to the start of the
 * exam day (local), assuming no further study. Null for an unknown goal or
 * one without a date.
 */
export async function getExamReadiness(
  userId: string,
  goalId: string,
  opts: { weightByDifficulty?: boolean; now?: Date } = {}
): Promise<(CourseReadiness & { examDate: string }) | null> {
  const [goal] = await db
    .select({ moduleId: moduleGoal.moduleId, dueDate: moduleGoal.dueDate })
    .from(moduleGoal)
    .where(eq(moduleGoal.id, goalId))
  if (!goal?.dueDate) return null
  const mod = await ownedModule(userId, goal.moduleId)
  if (!mod) return null
  const tz = await getUserTimeZoneSetting(userId)
  const at = startOfLocalDay(goal.dueDate, tz)
  const elements = await loadElements(userId, { moduleId: goal.moduleId })
  if (elements.length > 0) return { ...courseReadiness(elements, at, null, opts), examDate: goal.dueDate }
  const today = localDayKey(opts.now ?? new Date(), tz)
  return {
    ...courseReadiness([], at, await capacityInputs(goal.moduleId, mod.semesterId, today, goal.dueDate)),
    examDate: goal.dueDate,
  }
}
