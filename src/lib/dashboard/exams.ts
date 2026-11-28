import "server-only"
import { and, asc, eq, gte, inArray } from "drizzle-orm"
import { db } from "@/db"
import { studyEvent } from "@/db/schema"
import { addDaysToKey, dayKeyInZone, daysBetweenKeys } from "@/lib/today"
import { nextExamPerCourse, type ExamCandidate, type UpcomingExam } from "./exam-pick"
import { getUserCourses } from "./courses"

export type { UpcomingExam } from "./exam-pick"

const EXAM_GOALS = new Set(["exam", "oral_exam"])

/**
 * The next exam of every active or planned course, soonest first: exam goals with a due
 * date and scheduled exam events, merged per course. `today` is the user's day key.
 */
export async function getUpcomingExams(
  userId: string,
  today: string,
  timeZone: string | null
): Promise<UpcomingExam[]> {
  const courses = (await getUserCourses(userId)).filter(
    (c) => c.status === "planned" || c.status === "active"
  )
  if (courses.length === 0) return []
  const byId = new Map(courses.map((c) => [c.id, c]))

  const candidates: ExamCandidate[] = []
  for (const c of courses) {
    for (const g of c.goals) {
      if (EXAM_GOALS.has(g.type) && g.dueDate && g.dueDate >= today) {
        candidates.push({
          courseId: c.id,
          date: g.dueDate,
          title: g.title,
          source: "goal",
          goalId: g.id,
          oral: g.type === "oral_exam",
        })
      }
    }
  }

  // Start a day early in UTC terms: the user's "today" may begin before UTC's.
  const from = new Date(`${addDaysToKey(today, -1)}T00:00:00Z`)
  const events = await db.query.studyEvent.findMany({
    where: and(
      eq(studyEvent.userId, userId),
      eq(studyEvent.type, "exam"),
      gte(studyEvent.startsAt, from),
      inArray(studyEvent.moduleId, [...byId.keys()])
    ),
    orderBy: [asc(studyEvent.startsAt)],
    columns: { moduleId: true, startsAt: true, title: true, allDay: true },
  })
  for (const e of events) {
    if (!e.moduleId) continue
    const date = dayKeyInZone(e.startsAt, timeZone)
    if (date < today) continue
    candidates.push({
      courseId: e.moduleId,
      date,
      title: e.title,
      source: "event",
      goalId: null,
      oral: false,
    })
  }

  return nextExamPerCourse(candidates).map((exam) => ({
    ...exam,
    daysLeft: daysBetweenKeys(today, exam.date),
  }))
}
