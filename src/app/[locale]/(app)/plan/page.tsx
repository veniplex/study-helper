import type { Metadata } from "next"
import { Suspense } from "react"
import { CalendarDays } from "lucide-react"
import { getTranslations } from "next-intl/server"
import { requireSession } from "@/lib/auth/session"
import { getStudyContext } from "@/lib/studies/context"
import { Link } from "@/i18n/navigation"
import { PageHeader } from "@/components/layout/page-header"
import { PageSkeleton } from "@/components/layout/skeletons"
import { PlanSwitch, type PlanView } from "@/components/plan/plan-switch"
import { buttonVariants } from "@/components/ui/button"
import { EmptyState } from "@/components/ui/empty-state"
import CalendarPage from "../calendar/page"
import SemesterPlanPage from "./[semesterId]/page"

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("nav")
  return { title: t("plan") }
}

/**
 * Plan: one entry for "what do I do when". A switch picks the study plan of the active
 * semester or the calendar; both are the existing pages, rendered in place. Their own
 * routes (/plan/<semester>, /calendar) keep working.
 */
export default async function PlanPage({
  searchParams,
}: {
  searchParams: Promise<{ view?: string; semester?: string; event?: string }>
}) {
  const session = await requireSession()
  const t = await getTranslations("planHub")
  const query = await searchParams
  // A deep link to a calendar event (?event=) implies the calendar view.
  const view: PlanView = query.view === "calendar" || query.event ? "calendar" : "plan"

  const context = await getStudyContext(session.user.id)
  const semester =
    context.semesters.find((s) => s.id === query.semester) ?? context.activeSemester ?? null

  return (
    <div className="flex flex-col gap-4">
      <PageHeader title={t("title")} eyebrow={context.activeProgram?.name} />
      <PlanSwitch view={view} semesters={context.semesters} semesterId={semester?.id ?? null} />
      <Suspense key={`${view}-${semester?.id ?? ""}`} fallback={<PageSkeleton variant="detail" />}>
        {view === "calendar" ? (
          <CalendarPage searchParams={Promise.resolve({ event: query.event })} />
        ) : semester ? (
          <SemesterPlanPage params={Promise.resolve({ semesterId: semester.id })} />
        ) : (
          <EmptyState
            icon={CalendarDays}
            title={t("noSemesterTitle")}
            description={t("noSemesterText")}
            action={
              <Link href="/courses" className={buttonVariants()}>
                {t("toCourses")}
              </Link>
            }
          />
        )}
      </Suspense>
    </div>
  )
}
