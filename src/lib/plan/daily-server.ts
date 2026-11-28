import "server-only"
import { and, eq, gte, sql } from "drizzle-orm"
import { db } from "@/db"
import { planSession, semesterPlan, studyModule } from "@/db/schema"
import { recordReadinessSnapshot } from "@/lib/learning/stats-server"
import { localDayWindow } from "@/lib/practice/day"
import { getUserTimeZoneSetting } from "@/lib/practice/readiness-server"
import { generateConceptPlan } from "./backwards-server"
import { refreshEffortEstimates } from "./effort-server"
import { markPlanStale } from "./staleness"

/**
 * The daily plan upkeep of one user, run by the daily job before the reminder:
 * F19 minutes refresh (a cached or formula result without a model), the
 * backwards plan rebalanced from the learner's local today (idempotent: an
 * unchanged situation rewrites the same rows) and today's readiness snapshot.
 * Never throws for one failing semester: the others still run.
 */
export async function refreshUserPlans(userId: string, now: Date = new Date()): Promise<{ semesters: number; rebalanced: number }> {
  const plans = await db.select({ id: semesterPlan.id, semesterId: semesterPlan.semesterId }).from(semesterPlan).where(eq(semesterPlan.userId, userId))
  const today = localDayWindow(await getUserTimeZoneSetting(userId), now).dayKey
  let rebalanced = 0
  for (const p of plans) {
    try {
      const modules = await db.select({ id: studyModule.id }).from(studyModule).where(eq(studyModule.semesterId, p.semesterId))
      for (const m of modules) {
        try {
          await refreshEffortEstimates(userId, m.id)
        } catch (error) {
          console.error("[daily-plan] effort refresh failed", m.id, error)
        }
      }
      const res = await generateConceptPlan(userId, p.semesterId, { now, reason: "daily" })
      if (!res.ok) continue
      if (res.rebalance.changed) {
        rebalanced++
        // 1.x sessions of the same semester were laid out around the old blocks.
        const [legacy] = await db
          .select({ n: sql<number>`count(*)::int` })
          .from(planSession)
          .where(and(eq(planSession.semesterPlanId, p.id), eq(planSession.origin, "sessions"), gte(planSession.date, today)))
        if ((legacy?.n ?? 0) > 0) await markPlanStale(p.semesterId)
      }
    } catch (error) {
      console.error("[daily-plan] rebalance failed", p.semesterId, error)
    }
  }
  try {
    const ids = (
      await db.execute(sql`
        SELECT m.id FROM module m
        JOIN semester s ON s.id = m.semester_id JOIN degree_program d ON d.id = s.program_id
        WHERE d.user_id = ${userId} AND m.status IN ('planned', 'active')
      `)
    ) as unknown as { id: string }[]
    await recordReadinessSnapshot(userId, ids.map((r) => r.id), now)
  } catch (error) {
    console.error("[daily-plan] readiness snapshot failed", error)
  }
  return { semesters: plans.length, rebalanced }
}
