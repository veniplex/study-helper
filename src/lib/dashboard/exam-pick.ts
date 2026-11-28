/** Pure part of the exam lookup (see exam-pick.test.ts). */

export type ExamCandidate = {
  courseId: string
  /** Day key in the user's zone. */
  date: string
  title: string | null
  /** An exam goal carries attempts and bonus info; an event only a date. */
  source: "goal" | "event"
  goalId: string | null
  oral: boolean
}

export type UpcomingExam = ExamCandidate & { daysLeft: number }

/**
 * One exam per course: the earliest date wins; on the same date the goal beats the
 * event (it knows about attempts). Result is sorted by date, then course id.
 */
export function nextExamPerCourse(candidates: ExamCandidate[]): ExamCandidate[] {
  const best = new Map<string, ExamCandidate>()
  for (const c of candidates) {
    const current = best.get(c.courseId)
    if (
      !current ||
      c.date < current.date ||
      (c.date === current.date && c.source === "goal" && current.source === "event")
    ) {
      best.set(c.courseId, c)
    }
  }
  return [...best.values()].sort((a, b) =>
    a.date < b.date ? -1 : a.date > b.date ? 1 : a.courseId < b.courseId ? -1 : 1
  )
}
