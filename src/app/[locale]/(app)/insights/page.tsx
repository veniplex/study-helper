import type { Metadata } from "next"
import { Suspense } from "react"
import { ChartColumn } from "lucide-react"
import { getTranslations } from "next-intl/server"
import { requireSession } from "@/lib/auth/session"
import { getDashboardStats, getPreparednessByModule } from "@/lib/learning/stats-server"
import { getModuleFinalGrades } from "@/lib/studies/grades-server"
import { getStudyContext, type StudyContext } from "@/lib/studies/context"
import { getUserCourses } from "@/lib/dashboard/courses"
import { getDueCardsByCourse } from "@/lib/dashboard/course-overview"
import { getUpcomingExams } from "@/lib/dashboard/exams"
import { dayKeyInZone } from "@/lib/today"
import { getUserTimeZone } from "@/lib/today-server"
import { Link } from "@/i18n/navigation"
import { BentoGrid, GridItem, Skeleton } from "@/components/bento"
import { PageHeader } from "@/components/layout/page-header"
import { CourseReadinessList } from "@/components/learn/insights-courses"
import { SemesterOverviewCard } from "@/components/learn/semester-overview-card"
import {
  ActivityHeatmap,
  InsightStats,
  StudyWeekTile,
  TopCourseTile,
} from "@/components/learn/stats-card"
import { buttonVariants } from "@/components/ui/button"
import { EmptyState } from "@/components/ui/empty-state"
import { cn } from "@/lib/utils"

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("nav")
  return { title: t("insights") }
}

/** Study time, week bars, stat tiles and the activity heatmap. */
async function StatsGroup({ userId }: { userId: string }) {
  const stats = await getDashboardStats(userId)
  return (
    <>
      <StudyWeekTile stats={stats} />
      <TopCourseTile stats={stats} />
      <InsightStats stats={stats} />
      <ActivityHeatmap stats={stats} />
    </>
  )
}

/** Readiness per course (quiz results and card progress), exam countdown and cards due. */
async function CoursesGroup({ userId }: { userId: string }) {
  const timeZone = await getUserTimeZone(userId)
  const today = dayKeyInZone(new Date(), timeZone)
  const courses = (await getUserCourses(userId)).filter(
    (c) => c.status === "active" || c.status === "planned"
  )
  const ids = courses.map((c) => c.id)
  const [preparedness, due, exams] = await Promise.all([
    getPreparednessByModule(userId, ids),
    getDueCardsByCourse(userId, ids),
    getUpcomingExams(userId, today, timeZone),
  ])
  const examBy = new Map(exams.map((e) => [e.courseId, e.daysLeft]))
  return (
    <GridItem span="full">
      <CourseReadinessList
        rows={courses.map((c) => ({
          id: c.id,
          programId: c.programId,
          name: c.name,
          icon: c.icon,
          preparedness: preparedness.get(c.id) ?? null,
          dueCards: due.get(c.id) ?? 0,
          examDaysLeft: examBy.get(c.id) ?? null,
        }))}
      />
    </GridItem>
  )
}

/** Grades and semesters, with the target grade simulator. */
async function OverviewGroup({ userId, context }: { userId: string; context: StudyContext }) {
  const program = context.activeProgram
  const info = context.programs.find((p) => p.id === program?.id)
  if (!program || !info) return null
  const moduleIds = context.tree.flatMap((s) => s.modules.map((m) => m.id))
  const [finalGrades, preparedness] = await Promise.all([
    getModuleFinalGrades(program.id),
    getPreparednessByModule(userId, moduleIds),
  ])
  return (
    <GridItem span="full">
      <SemesterOverviewCard
        programId={program.id}
        gradingSystem={info.gradingSystem}
        targetEcts={info.targetEcts}
        gradeGoal={info.gradeGoal}
        currentSemesterId={context.currentSemesterId}
        semesters={context.tree.map((s) => ({
          id: s.id,
          name: s.name,
          startDate: s.startDate,
          endDate: s.endDate,
          modules: s.modules,
        }))}
        finalGrades={finalGrades}
        preparedness={preparedness}
      />
    </GridItem>
  )
}

function GroupSkeleton({ className }: { className?: string }) {
  return <Skeleton variant="tile" className={cn("bp-col-full", className)} />
}

/**
 * Insights: where the numbers live. Study time and activity, readiness per course, and the
 * grades and semesters that used to sit on the dashboard. Each group streams in on its own.
 */
export default async function InsightsPage() {
  const session = await requireSession()
  const t = await getTranslations("insights")
  const context = await getStudyContext(session.user.id)

  return (
    <>
      <PageHeader title={t("title")} eyebrow={context.activeProgram?.name} />
      {!context.activeProgram ? (
        <EmptyState
          icon={ChartColumn}
          title={t("emptyTitle")}
          description={t("emptyText")}
          action={
            <Link href="/courses" className={cn(buttonVariants(), "no-underline")}>
              {t("toCourses")}
            </Link>
          }
        />
      ) : (
        <BentoGrid className="bp-grid--dense">
          <Suspense fallback={<GroupSkeleton className="h-72!" />}>
            <StatsGroup userId={session.user.id} />
          </Suspense>
          <Suspense fallback={<GroupSkeleton className="h-48!" />}>
            <CoursesGroup userId={session.user.id} />
          </Suspense>
          <Suspense fallback={<GroupSkeleton className="h-64!" />}>
            <OverviewGroup userId={session.user.id} context={context} />
          </Suspense>
        </BentoGrid>
      )}
    </>
  )
}
