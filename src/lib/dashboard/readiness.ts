import "server-only"
import { cache } from "react"
import { and, asc, eq, isNull } from "drizzle-orm"
import { db } from "@/db"
import { outlineTopic, planMeta, planTask, semesterPlan } from "@/db/schema"
import { expandAbsences } from "@/lib/plan/absences"
import { capacityMinutes, computeReadiness, type Readiness } from "@/lib/plan/readiness"
import type { ScheduleWarning } from "@/lib/plan/scheduler"
import { getPreparednessByModule } from "@/lib/learning/stats-server"
import { getCourseReadiness, getExamReadiness, getTopicReadiness } from "@/lib/practice/readiness-server"

export type PlanReadiness = {
  status: Readiness
  warningKinds: ScheduleWarning["kind"][]
}

/**
 * Traffic-light readiness for a course's exam: the minutes of open plan tasks against the
 * study capacity left before the exam. null when there is no plan with availability yet.
 * (Moved here from the module page so Today and the course overview share it.)
 */
export const getPlanReadiness = cache(async function getPlanReadiness(
  moduleId: string,
  semesterId: string,
  examDate: string,
  today: string
): Promise<PlanReadiness | null> {
  if (examDate <= today) return null
  // A course on the backwards plan: its own feasibility check (minutes needed vs. minutes
  // the learner has before the exam) replaces the 1.x task-minutes comparison.
  const [stored] = await db
    .select({ data: planMeta.data })
    .from(planMeta)
    .where(and(eq(planMeta.kind, "plan"), eq(planMeta.key, semesterId)))
  const conceptPlan = stored?.data.kind === "plan" ? stored.data.courses.find((c) => c.moduleId === moduleId) : undefined
  if (conceptPlan && conceptPlan.status !== "past") {
    return {
      status: conceptPlan.status === "on_track" ? "on_track" : conceptPlan.status === "tight" ? "at_risk" : "unreachable",
      warningKinds: conceptPlan.shortfall ? ["no_capacity"] : [],
    }
  }
  const [semPlan, openTasks] = await Promise.all([
    db.query.semesterPlan.findFirst({
      where: eq(semesterPlan.semesterId, semesterId),
      columns: { availability: true, lastWarnings: true },
    }),
    db.query.planTask.findMany({
      where: and(eq(planTask.moduleId, moduleId), eq(planTask.done, false)),
      columns: { estimatedMinutes: true },
    }),
  ])
  if (!semPlan || (semPlan.availability.weekly?.length ?? 0) === 0) return null
  const remainingMinutes = openTasks.reduce((sum, t) => sum + t.estimatedMinutes, 0)
  const blocked = expandAbsences(
    semPlan.availability,
    new Date(`${today}T00:00:00`),
    new Date(`${examDate}T00:00:00`)
  ).map((w) => ({ date: w.date, from: w.from, to: w.to }))
  const capacity = capacityMinutes({
    today,
    examDate,
    weekly: semPlan.availability.weekly,
    blocked,
  })
  return {
    status: computeReadiness({ remainingMinutes, capacityMinutes: capacity }),
    warningKinds: (semPlan.lastWarnings ?? [])
      .filter((w) => w.moduleId == null || w.moduleId === moduleId)
      .map((w) => w.kind),
  }
})

/** The 0 to 100 preparedness of one course (quiz results and card progress); null without data. */
export async function getCoursePreparedness(
  userId: string,
  moduleId: string
): Promise<number | null> {
  const map = await getPreparednessByModule(userId, [moduleId])
  return map.get(moduleId) ?? null
}

export type CourseReadinessView = {
  /** `memory`: from the learner's memory states; `capacity_fallback`: the 1.x traffic light (course has no knowledge elements); `none`: nothing to show. */
  source: "memory" | "capacity_fallback" | "none"
  /** 0 to 100; null when the source is not `memory`. */
  percent: number | null
  /** Traffic light of the 1.x capacity check, only for `capacity_fallback`. */
  trafficLight: Readiness | null
  /** new | weak | shaky | solid, only for `memory`. */
  status: "new" | "weak" | "shaky" | "solid" | null
}

/** Readiness of a course from `src/lib/practice`, with the documented capacity fallback for legacy courses. */
export async function getCourseReadinessView(userId: string, moduleId: string): Promise<CourseReadinessView> {
  const r = await getCourseReadiness(userId, moduleId)
  if (r?.source === "memory") {
    return {
      source: "memory",
      percent: r.summary.readiness == null ? null : Math.round(r.summary.readiness * 100),
      trafficLight: null,
      status: r.summary.status,
    }
  }
  if (r?.source === "capacity_fallback") return { source: "capacity_fallback", percent: null, trafficLight: r.trafficLight, status: null }
  return { source: "none", percent: null, trafficLight: null, status: null }
}

export type TopicStateRow = {
  topicId: string
  title: string
  status: "new" | "weak" | "shaky" | "solid"
  /** 0 to 100; null when no element counts. */
  percent: number | null
  introduced: number
  counted: number
}

/** Topic states of a course (new, weak, shaky, solid) from the memory model, in the learner's order. */
export async function getCourseTopicStates(userId: string, moduleId: string): Promise<TopicStateRow[]> {
  const rows = await db
    .select({ id: outlineTopic.id, title: outlineTopic.title })
    .from(outlineTopic)
    .where(
      and(
        eq(outlineTopic.userId, userId),
        eq(outlineTopic.moduleId, moduleId),
        eq(outlineTopic.learnerState, "active"),
        isNull(outlineTopic.mergedIntoId)
      )
    )
    .orderBy(asc(outlineTopic.sortOrder), asc(outlineTopic.createdAt))
  const out: TopicStateRow[] = []
  for (const t of rows) {
    const r = await getTopicReadiness(userId, t.id)
    if (!r) continue
    out.push({
      topicId: t.id,
      title: t.title,
      status: r.status,
      percent: r.readiness == null ? null : Math.round(r.readiness * 100),
      introduced: r.introduced,
      counted: r.counted,
    })
  }
  return out
}

/** Readiness projected to the exam day ("ready by the exam"), 0 to 100, for an exam goal. */
export async function getExamReadinessPercent(userId: string, goalId: string): Promise<number | null> {
  const r = await getExamReadiness(userId, goalId)
  return r?.source === "memory" && r.summary.readiness != null ? Math.round(r.summary.readiness * 100) : null
}
