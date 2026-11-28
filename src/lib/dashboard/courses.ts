import "server-only"
import { cache } from "react"
import { asc, eq } from "drizzle-orm"
import { db } from "@/db"
import { degreeProgram } from "@/db/schema"
import type { GoalGradingRole, GoalType, ModuleStatus } from "@/db/schema/studies"

export type CourseGoalRef = {
  id: string
  type: GoalType
  title: string | null
  gradingRole: GoalGradingRole
  dueDate: string | null
  maxAttempts: number
}

/** A course (the concept's name for a `module`) with the ids needed to link to it. */
export type CourseRef = {
  id: string
  name: string
  icon: string | null
  color: string | null
  status: ModuleStatus
  programId: string
  semesterId: string
  goals: CourseGoalRef[]
}

/**
 * Every course of the user across all degree programs. Cached per request, so the tiles
 * of one page share one query. Later the new backend's course list can replace this.
 */
export const getUserCourses = cache(async (userId: string): Promise<CourseRef[]> => {
  const programs = await db.query.degreeProgram.findMany({
    where: eq(degreeProgram.userId, userId),
    orderBy: [asc(degreeProgram.sortOrder), asc(degreeProgram.createdAt)],
    columns: { id: true },
    with: {
      semesters: {
        columns: { id: true },
        with: {
          modules: {
            orderBy: (m) => [asc(m.sortOrder), asc(m.createdAt)],
            columns: { id: true, name: true, icon: true, color: true, status: true },
            with: {
              goals: {
                orderBy: (g) => [asc(g.sortOrder), asc(g.createdAt)],
                columns: {
                  id: true,
                  type: true,
                  title: true,
                  gradingRole: true,
                  dueDate: true,
                  maxAttempts: true,
                },
              },
            },
          },
        },
      },
    },
  })
  return programs.flatMap((p) =>
    p.semesters.flatMap((s) =>
      s.modules.map((m) => ({
        id: m.id,
        name: m.name,
        icon: m.icon,
        color: m.color,
        status: m.status,
        programId: p.id,
        semesterId: s.id,
        goals: m.goals,
      }))
    )
  )
})
