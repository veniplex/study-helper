import "server-only"
import { cache } from "react"
import { and, eq } from "drizzle-orm"
import { db } from "@/db"
import { planTask, semesterPlan } from "@/db/schema"
import { expandAbsences } from "@/lib/plan/absences"
import { capacityMinutes, computeReadiness, type Readiness } from "@/lib/plan/readiness"
import type { ScheduleWarning } from "@/lib/plan/scheduler"
import { getPreparednessByModule } from "@/lib/learning/stats-server"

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
