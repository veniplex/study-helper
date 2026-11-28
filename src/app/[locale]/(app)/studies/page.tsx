import type { Metadata } from "next"
import { asc, eq } from "drizzle-orm"
import { GraduationCap } from "lucide-react"
import { getTranslations } from "next-intl/server"
import { db } from "@/db"
import { degreeProgram } from "@/db/schema"
import { requireSession } from "@/lib/auth/session"
import { earnedEcts, formatGrade, programAverage } from "@/lib/grades"
import { Link } from "@/i18n/navigation"
import { BentoGrid, StatTile, Tile, TileMeta, TileTitle } from "@/components/bento"
import { PageHeader } from "@/components/layout/page-header"
import { ProgramDialog } from "@/components/studies/program-dialog"
import { EmptyState } from "@/components/ui/empty-state"

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("nav")
  return { title: t("studies") }
}

/** All degree programs, each as a tile with ECTS, average and course count. */
export default async function StudiesPage() {
  const session = await requireSession()
  const t = await getTranslations("studies")

  const programs = await db.query.degreeProgram.findMany({
    where: eq(degreeProgram.userId, session.user.id),
    orderBy: [asc(degreeProgram.sortOrder), asc(degreeProgram.createdAt)],
    with: {
      semesters: {
        with: { modules: { with: { grades: true } } },
      },
    },
  })

  return (
    <div className="flex flex-col gap-4">
      <PageHeader title={t("title")} backHref="/courses" backLabel={t("backToCourses")} />
      <div className="flex justify-end">
        <ProgramDialog />
      </div>

      {programs.length === 0 ? (
        <EmptyState icon={GraduationCap} title={t("empty")} />
      ) : (
        <BentoGrid>
          {programs.map((program) => {
            const modules = program.semesters.flatMap((s) => s.modules)
            const ects = earnedEcts(modules)
            const avg = programAverage(modules)
            return (
              <Tile
                key={program.id}
                as={Link}
                href={`/studies/${program.id}/settings`}
                span={2}
                className="gap-3 no-underline"
              >
                <div>
                  <TileTitle as="h2">{program.name}</TileTitle>
                  <TileMeta>
                    {[program.degreeType, program.institution].filter(Boolean).join(" · ")}
                  </TileMeta>
                </div>
                <div className="grid grid-cols-3 gap-2">
                  <StatTile
                    value={`${ects}${program.targetEcts ? ` / ${program.targetEcts}` : ""}`}
                    label={t("stats.ects")}
                    className="bg-surface-2!"
                  />
                  <StatTile
                    value={formatGrade(avg, program.gradingSystem)}
                    label={t("stats.average")}
                    className="bg-surface-2!"
                  />
                  <StatTile
                    value={modules.length}
                    label={t("stats.modules")}
                    className="bg-surface-2!"
                  />
                </div>
              </Tile>
            )
          })}
        </BentoGrid>
      )}
    </div>
  )
}
