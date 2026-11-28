import type { Metadata } from "next"
import { Suspense } from "react"
import { GraduationCap } from "lucide-react"
import { getFormatter, getTranslations } from "next-intl/server"
import { requireSession } from "@/lib/auth/session"
import { getPreparednessByModule } from "@/lib/learning/stats-server"
import { getStudyContext, type SemesterModule, type SemesterNode } from "@/lib/studies/context"
import { getDueCardsByCourse } from "@/lib/dashboard/course-overview"
import { getUpcomingExams } from "@/lib/dashboard/exams"
import { readinessState } from "@/lib/dashboard/readiness-word"
import { dayKeyInZone } from "@/lib/today"
import { getUserTimeZone } from "@/lib/today-server"
import { Link } from "@/i18n/navigation"
import {
  BentoGrid,
  GridItem,
  Skeleton,
  Tile,
  TileEyebrow,
  TileMeta,
  TileTitle,
  TopicStatus,
} from "@/components/bento"
import { ContextSwitcher } from "@/components/layout/context-switcher"
import { PageHeader } from "@/components/layout/page-header"
import { ModuleStatusBadge } from "@/components/learn/module-status-badge"
import { CourseMenu, SemesterMenu } from "@/components/studies/entity-menus"
import { ModuleDialog } from "@/components/studies/module-dialog"
import { ModuleDisc } from "@/components/studies/module-disc"
import { ProgramDialog } from "@/components/studies/program-dialog"
import { SemesterDialog } from "@/components/studies/semester-dialog"
import { buttonVariants } from "@/components/ui/button"
import { EmptyState } from "@/components/ui/empty-state"
import { cn } from "@/lib/utils"

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("nav")
  return { title: t("courses") }
}

type CourseFacts = {
  /** Day key and days left of the next exam. */
  exam: { date: string; daysLeft: number } | null
  dueCards: number
  preparedness: number | null
}

async function CourseTile({
  programId,
  semesterId,
  module: mod,
  facts,
}: {
  programId: string
  semesterId: string
  module: SemesterModule
  facts: CourseFacts
}) {
  const t = await getTranslations("courses")
  const tState = await getTranslations("today.exam.state")
  const format = await getFormatter()
  const state = readinessState(facts.preparedness)
  const examLine = facts.exam
    ? t("nextExam", {
        date: format.dateTime(new Date(`${facts.exam.date}T12:00:00Z`), {
          day: "numeric",
          month: "short",
          timeZone: "UTC",
        }),
        days: facts.exam.daysLeft,
      })
    : t("noExam")

  return (
    <GridItem span={2} className="relative">
      <Tile
        as={Link}
        href={`/studies/${programId}/${mod.id}`}
        className="h-full gap-2 pr-16 no-underline"
      >
        <ModuleDisc icon={mod.icon} name={mod.name} showInitial />
        <TileEyebrow>
          {[mod.code, mod.ects != null ? t("ects", { ects: mod.ects }) : null]
            .filter(Boolean)
            .join(" · ") || " "}
        </TileEyebrow>
        <TileTitle as="h3">{mod.name}</TileTitle>
        <TileMeta>{examLine}</TileMeta>
        <TileMeta>{t("dueCards", { count: facts.dueCards })}</TileMeta>
        <TopicStatus
          state={state}
          stateWord={tState(state)}
          showState
          className="min-h-9! max-w-56 bg-transparent! px-0!"
        >
          {t("readiness")}
        </TopicStatus>
        <div>
          <ModuleStatusBadge status={mod.status} />
        </div>
      </Tile>
      <div className="absolute top-3 right-3">
        <CourseMenu
          semesterId={semesterId}
          module={{
            id: mod.id,
            name: mod.name,
            code: mod.code,
            ects: mod.ects,
            instructor: mod.instructor,
            status: mod.status,
            icon: mod.icon,
            color: mod.color,
          }}
        />
      </div>
    </GridItem>
  )
}

async function SemesterSection({
  semester,
  programId,
  facts,
}: {
  semester: SemesterNode
  programId: string
  facts: Map<string, CourseFacts>
}) {
  const t = await getTranslations("courses")
  return (
    <section aria-label={semester.name} className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="bp-tile__title m-0">{semester.name}</h2>
        <div className="flex items-center gap-1">
          <ModuleDialog semesterId={semester.id} />
          <SemesterMenu
            programId={programId}
            semester={{
              id: semester.id,
              name: semester.name,
              startDate: semester.startDate,
              endDate: semester.endDate,
            }}
          />
        </div>
      </div>
      {semester.modules.length === 0 ? (
        <p className="bp-row__sub m-0">{t("noModules")}</p>
      ) : (
        <BentoGrid>
          {semester.modules.map((mod) => (
            <CourseTile
              key={mod.id}
              programId={programId}
              semesterId={semester.id}
              module={mod}
              facts={facts.get(mod.id) ?? { exam: null, dueCards: 0, preparedness: null }}
            />
          ))}
        </BentoGrid>
      )}
    </section>
  )
}

async function CourseSections({
  userId,
  programId,
  tree,
  activeSemesterId,
}: {
  userId: string
  programId: string
  tree: SemesterNode[]
  activeSemesterId: string | null
}) {
  const t = await getTranslations("courses")
  const timeZone = await getUserTimeZone(userId)
  const today = dayKeyInZone(new Date(), timeZone)
  const ids = tree.flatMap((s) => s.modules.map((m) => m.id))
  const [exams, due, preparedness] = await Promise.all([
    getUpcomingExams(userId, today, timeZone),
    getDueCardsByCourse(userId, ids),
    getPreparednessByModule(userId, ids),
  ])
  const examBy = new Map(exams.map((e) => [e.courseId, { date: e.date, daysLeft: e.daysLeft }]))
  const facts = new Map<string, CourseFacts>(
    ids.map((id) => [
      id,
      {
        exam: examBy.get(id) ?? null,
        dueCards: due.get(id) ?? 0,
        preparedness: preparedness.get(id) ?? null,
      },
    ])
  )

  const activeIndex = Math.max(
    0,
    tree.findIndex((s) => s.id === activeSemesterId)
  )
  const active = tree[activeIndex]
  const upcoming = tree.slice(activeIndex + 1)
  const older = tree.slice(0, activeIndex).reverse()
  if (!active) return null

  return (
    <div className="flex flex-col gap-6">
      <SemesterSection semester={active} programId={programId} facts={facts} />
      {upcoming.map((s) => (
        <SemesterSection key={s.id} semester={s} programId={programId} facts={facts} />
      ))}
      {older.length > 0 && (
        <details className="group flex flex-col gap-3">
          <summary className="bp-chip w-fit list-none">
            {t("older", { count: older.length })}
          </summary>
          <div className="mt-3 flex flex-col gap-6">
            {older.map((s) => (
              <SemesterSection key={s.id} semester={s} programId={programId} facts={facts} />
            ))}
          </div>
        </details>
      )}
    </div>
  )
}

function CoursesSkeleton() {
  return (
    <BentoGrid>
      <GridItem span={2}>
        <Skeleton variant="tile" className="h-64!" />
      </GridItem>
      <GridItem span={2}>
        <Skeleton variant="tile" className="h-64!" />
      </GridItem>
      <GridItem span={2}>
        <Skeleton variant="tile" className="h-64!" />
      </GridItem>
    </BentoGrid>
  )
}

export default async function CoursesPage() {
  const session = await requireSession()
  const t = await getTranslations("courses")
  const context = await getStudyContext(session.user.id)
  const program = context.activeProgram

  return (
    <div className="flex flex-col gap-6">
      <PageHeader title={t("title")} eyebrow={program?.name} />

      {!program ? (
        <EmptyState
          icon={GraduationCap}
          title={t("noProgramTitle")}
          description={t("noProgramText")}
          action={<ProgramDialog />}
        />
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-3">
            <div className="min-w-0 flex-1 basis-64">
              <ContextSwitcher context={context} />
            </div>
            {context.tree.length > 0 && <SemesterDialog programId={program.id} />}
            <Link
              href="/studies"
              className={cn(buttonVariants({ variant: "outline", size: "sm" }), "no-underline")}
            >
              {t("managePrograms")}
            </Link>
          </div>
          {context.tree.length === 0 ? (
            <EmptyState
              title={t("noSemestersTitle")}
              description={t("noSemestersText")}
              action={<SemesterDialog programId={program.id} />}
            />
          ) : (
            <Suspense fallback={<CoursesSkeleton />}>
              <CourseSections
                userId={session.user.id}
                programId={program.id}
                tree={context.tree}
                activeSemesterId={context.activeSemester?.id ?? null}
              />
            </Suspense>
          )}
        </>
      )}
    </div>
  )
}
