import type { Metadata } from "next"
import { Suspense } from "react"
import { ChartColumn } from "lucide-react"
import { getTranslations } from "next-intl/server"
import { requireSession } from "@/lib/auth/session"
import { getDashboardStats, getPreparednessByModule } from "@/lib/learning/stats-server"
import { getModuleFinalGrades } from "@/lib/studies/grades-server"
import { getStudyContext, type StudyContext } from "@/lib/studies/context"
import { Link } from "@/i18n/navigation"
import { Skeleton } from "@/components/bento"
import { PageHeader } from "@/components/layout/page-header"
import { SemesterOverviewCard } from "@/components/learn/semester-overview-card"
import { StatsCard } from "@/components/learn/stats-card"
import { buttonVariants } from "@/components/ui/button"
import { EmptyState } from "@/components/ui/empty-state"

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("nav")
  return { title: t("insights") }
}

async function StatsSection({ userId }: { userId: string }) {
  const stats = await getDashboardStats(userId)
  return <StatsCard stats={stats} />
}

async function OverviewSection({ userId, context }: { userId: string; context: StudyContext }) {
  const program = context.activeProgram
  const info = context.programs.find((p) => p.id === program?.id)
  if (!program || !info) return null
  const moduleIds = context.tree.flatMap((s) => s.modules.map((m) => m.id))
  const [finalGrades, preparedness] = await Promise.all([
    getModuleFinalGrades(program.id),
    getPreparednessByModule(userId, moduleIds),
  ])
  return (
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
  )
}

function SectionSkeleton() {
  return <Skeleton variant="tile" className="h-64!" />
}

/**
 * Insights: where the numbers live. For now it hosts the learning statistics and the
 * semester and grade overview that used to sit on the dashboard.
 */
export default async function InsightsPage() {
  const session = await requireSession()
  const t = await getTranslations("insights")
  const context = await getStudyContext(session.user.id)

  return (
    <div className="flex flex-col gap-4">
      <PageHeader title={t("title")} eyebrow={context.activeProgram?.name} />
      {!context.activeProgram ? (
        <EmptyState
          icon={ChartColumn}
          title={t("emptyTitle")}
          description={t("emptyText")}
          action={
            <Link href="/courses" className={buttonVariants()}>
              {t("toCourses")}
            </Link>
          }
        />
      ) : (
        <>
          <Suspense fallback={<SectionSkeleton />}>
            <StatsSection userId={session.user.id} />
          </Suspense>
          <Suspense fallback={<SectionSkeleton />}>
            <OverviewSection userId={session.user.id} context={context} />
          </Suspense>
        </>
      )}
    </div>
  )
}
