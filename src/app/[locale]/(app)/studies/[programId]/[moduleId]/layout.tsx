import type { Metadata } from "next"
import { notFound } from "next/navigation"
import { eq } from "drizzle-orm"
import { getTranslations } from "next-intl/server"
import { db } from "@/db"
import { studyModule } from "@/db/schema"
import { getSession, requireSession } from "@/lib/auth/session"
import { isAiAvailable } from "@/lib/ai/registry"
import { enabledTools } from "@/config/module-tabs"
import { formatGrade, moduleGrade } from "@/lib/grades"
import { hasGoal } from "@/lib/studies/goals"
import { PageContextSetter } from "@/components/ai/page-context"
import { PageHeader } from "@/components/layout/page-header"
import { CourseChrome } from "@/components/studies/course-chrome"
import { ModuleTabs } from "@/components/studies/module-tabs"
import { Badge } from "@/components/ui/badge"

const statusVariant = {
  planned: "outline",
  active: "soft",
  passed: "mint",
  failed: "rose",
} as const

/**
 * Names the tab after the module. This is the segment where it matters most:
 * students keep several modules open at once, and every tab used to read
 * "StudyHelper". Ownership is re-checked in the layout below — this lookup only
 * decides a title, so it deliberately doesn't 404 on its own.
 */
export async function generateMetadata({
  params,
}: {
  params: Promise<{ moduleId: string }>
}): Promise<Metadata> {
  const { moduleId } = await params
  const session = await getSession()
  if (!session) return {}
  const mod = await db.query.studyModule.findFirst({
    where: eq(studyModule.id, moduleId),
    columns: { name: true },
    with: { semester: { with: { program: { columns: { userId: true } } } } },
  })
  if (!mod || mod.semester.program.userId !== session.user.id) return {}
  return { title: mod.name }
}

export default async function ModuleWorkspaceLayout({
  children,
  params,
}: {
  children: React.ReactNode
  params: Promise<{ programId: string; moduleId: string }>
}) {
  const { programId, moduleId } = await params
  const session = await requireSession()
  const t = await getTranslations("studies")
  const tNav = await getTranslations("nav")

  const mod = await db.query.studyModule.findFirst({
    where: eq(studyModule.id, moduleId),
    with: {
      semester: { with: { program: true } },
      grades: true,
      goals: { columns: { type: true } },
    },
  })
  if (
    !mod ||
    mod.semester.program.userId !== session.user.id ||
    mod.semester.programId !== programId
  ) {
    notFound()
  }

  const statusLabels = {
    planned: t("module.statusPlanned"),
    active: t("module.statusActive"),
    passed: t("module.statusPassed"),
    failed: t("module.statusFailed"),
  } as const
  const grade = moduleGrade(mod.grades)
  const aiAvailable = await isAiAvailable()

  return (
    <div className="flex flex-col gap-4">
      <PageContextSetter moduleId={mod.id} moduleName={mod.name} />
      <CourseChrome
        header={
          <PageHeader
            title={mod.name}
            eyebrow={`${mod.semester.program.name} · ${mod.semester.name}`}
            backHref="/courses"
            backLabel={tNav("courses")}
          />
        }
      >
        <div className="flex flex-wrap items-center gap-2 text-sm">
          {mod.code && <span className="text-muted-foreground">{mod.code}</span>}
          <Badge variant={statusVariant[mod.status]}>{statusLabels[mod.status]}</Badge>
          {mod.ects != null && (
            <span className="text-muted-foreground">
              {mod.ects} {t("stats.ects")}
            </span>
          )}
          {grade != null && (
            <span className="font-bold">
              {t("grades.final")}: {formatGrade(grade, mod.semester.program.gradingSystem)}
            </span>
          )}
        </div>
        <ModuleTabs
          basePath={`/studies/${programId}/${moduleId}`}
          aiAvailable={aiAvailable}
          enabledTools={enabledTools(
            mod.goals.map((g) => g.type),
            mod.toolOverrides
          )}
          hasThesisGoal={hasGoal(mod.goals, "thesis")}
          moduleId={moduleId}
        />
      </CourseChrome>
      {children}
    </div>
  )
}
