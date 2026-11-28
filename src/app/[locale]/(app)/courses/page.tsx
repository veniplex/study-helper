import type { Metadata } from "next"
import { Suspense } from "react"
import { and, asc, eq, gte, inArray } from "drizzle-orm"
import { GraduationCap } from "lucide-react"
import { getFormatter, getTranslations } from "next-intl/server"
import { db } from "@/db"
import { studyEvent } from "@/db/schema"
import { requireSession } from "@/lib/auth/session"
import { getStudyContext, type SemesterModule, type SemesterNode } from "@/lib/studies/context"
import { Link } from "@/i18n/navigation"
import {
  BentoGrid,
  GridItem,
  Skeleton,
  Tile,
  TileEyebrow,
  TileMeta,
  TileTitle,
} from "@/components/bento"
import { ContextSwitcher } from "@/components/layout/context-switcher"
import { PageHeader } from "@/components/layout/page-header"
import { ModuleDialog } from "@/components/studies/module-dialog"
import { ProgramDialog } from "@/components/studies/program-dialog"
import { SemesterDialog } from "@/components/studies/semester-dialog"
import { Badge } from "@/components/ui/badge"
import { buttonVariants } from "@/components/ui/button"
import { EmptyState } from "@/components/ui/empty-state"

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("nav")
  return { title: t("courses") }
}

const EXAM_GOALS = new Set(["exam", "oral_exam"])

/** Earliest upcoming exam per module: scheduled exam events and exam goals with a due date. */
async function nextExamDates(
  userId: string,
  modules: SemesterModule[]
): Promise<Map<string, Date>> {
  const next = new Map<string, Date>()
  if (modules.length === 0) return next
  const now = new Date()
  const today = now.toISOString().slice(0, 10)
  const events = await db.query.studyEvent.findMany({
    where: and(
      eq(studyEvent.userId, userId),
      eq(studyEvent.type, "exam"),
      gte(studyEvent.startsAt, now),
      inArray(
        studyEvent.moduleId,
        modules.map((m) => m.id)
      )
    ),
    orderBy: [asc(studyEvent.startsAt)],
    columns: { moduleId: true, startsAt: true },
  })
  const consider = (moduleId: string | null, date: Date) => {
    if (!moduleId) return
    const current = next.get(moduleId)
    if (!current || date < current) next.set(moduleId, date)
  }
  for (const e of events) consider(e.moduleId, e.startsAt)
  for (const m of modules) {
    for (const g of m.goals) {
      if (EXAM_GOALS.has(g.type) && g.dueDate && g.dueDate >= today) {
        consider(m.id, new Date(`${g.dueDate}T00:00:00`))
      }
    }
  }
  return next
}

const statusBadge = {
  planned: "outline",
  active: "soft",
  passed: "mint",
  failed: "rose",
} as const

async function CourseTile({
  programId,
  module: mod,
  examDate,
}: {
  programId: string
  module: SemesterModule
  examDate: Date | undefined
}) {
  const t = await getTranslations("courses")
  const tStudies = await getTranslations("studies")
  const format = await getFormatter()
  const statusLabel = {
    planned: tStudies("module.statusPlanned"),
    active: tStudies("module.statusActive"),
    passed: tStudies("module.statusPassed"),
    failed: tStudies("module.statusFailed"),
  }[mod.status]

  return (
    <Tile
      as={Link}
      href={`/studies/${programId}/${mod.id}`}
      span={2}
      className="gap-2 no-underline"
    >
      <TileEyebrow>
        {[mod.code, mod.ects != null ? t("ects", { ects: mod.ects }) : null]
          .filter(Boolean)
          .join(" · ") || " "}
      </TileEyebrow>
      <TileTitle as="h3">{mod.name}</TileTitle>
      <TileMeta>
        {examDate
          ? t("nextExam", { date: format.dateTime(examDate, { dateStyle: "medium" }) })
          : t("noExam")}
      </TileMeta>
      <div>
        <Badge variant={statusBadge[mod.status]}>{statusLabel}</Badge>
      </div>
    </Tile>
  )
}

async function SemesterSection({
  semester,
  programId,
  examDates,
  heading,
}: {
  semester: SemesterNode
  programId: string
  examDates: Map<string, Date>
  heading: string
}) {
  const t = await getTranslations("courses")
  return (
    <section aria-label={heading} className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="bp-tile__title m-0">{heading}</h2>
        <ModuleDialog semesterId={semester.id} />
      </div>
      {semester.modules.length === 0 ? (
        <p className="m-0 text-sm text-muted-foreground">{t("noModules")}</p>
      ) : (
        <BentoGrid>
          {semester.modules.map((mod) => (
            <CourseTile
              key={mod.id}
              programId={programId}
              module={mod}
              examDate={examDates.get(mod.id)}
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
  const examDates = await nextExamDates(
    userId,
    tree.flatMap((s) => s.modules)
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
      <SemesterSection
        semester={active}
        programId={programId}
        examDates={examDates}
        heading={active.name}
      />
      {upcoming.map((s) => (
        <SemesterSection
          key={s.id}
          semester={s}
          programId={programId}
          examDates={examDates}
          heading={s.name}
        />
      ))}
      {older.length > 0 && (
        <details className="group flex flex-col gap-3">
          <summary className="bp-chip w-fit list-none">
            {t("older", { count: older.length })}
          </summary>
          <div className="mt-3 flex flex-col gap-6">
            {older.map((s) => (
              <SemesterSection
                key={s.id}
                semester={s}
                programId={programId}
                examDates={examDates}
                heading={s.name}
              />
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
        <Skeleton variant="tile" />
      </GridItem>
      <GridItem span={2}>
        <Skeleton variant="tile" />
      </GridItem>
      <GridItem span={2}>
        <Skeleton variant="tile" />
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
            <Link href="/studies" className={buttonVariants({ variant: "outline", size: "sm" })}>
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
