import { notFound } from "next/navigation"
import { getTranslations } from "next-intl/server"
import { requireSession } from "@/lib/auth/session"
import { ownProgram } from "@/lib/studies/access"
import { Tile, TileTitle } from "@/components/bento"
import { PageHeader } from "@/components/layout/page-header"
import { GradeScaleEditor } from "@/components/learn/grade-scale-editor"
import { ProgramDialog } from "@/components/studies/program-dialog"

/** Program settings: the program's details and its grade scale. */
export default async function ProgramSettingsPage({
  params,
}: {
  params: Promise<{ programId: string }>
}) {
  const { programId } = await params
  const session = await requireSession()
  const t = await getTranslations("studies.programSettings")

  let program
  try {
    program = await ownProgram(programId, session.user.id)
  } catch {
    notFound()
  }

  return (
    <div className="mx-auto flex w-full max-w-2xl flex-col gap-4">
      <PageHeader
        title={t("title")}
        eyebrow={program.name}
        backHref="/insights"
        backLabel={t("back")}
      />

      <Tile className="gap-3">
        <div className="flex items-center justify-between gap-3">
          <TileTitle as="h2">{t("meta")}</TileTitle>
          <ProgramDialog
            program={{
              id: program.id,
              name: program.name,
              degreeType: program.degreeType,
              institution: program.institution,
              targetEcts: program.targetEcts,
              thesisMaxAttempts: program.thesisMaxAttempts,
            }}
          />
        </div>
        <dl className="m-0 grid grid-cols-2 gap-x-4 gap-y-3 text-sm">
          <dt className="bp-row__sub">{t("name")}</dt>
          <dd className="m-0 font-bold">{program.name}</dd>
          <dt className="bp-row__sub">{t("degreeType")}</dt>
          <dd className="m-0">{program.degreeType ?? "–"}</dd>
          <dt className="bp-row__sub">{t("institution")}</dt>
          <dd className="m-0">{program.institution ?? "–"}</dd>
          <dt className="bp-row__sub">{t("targetEcts")}</dt>
          <dd className="m-0">{program.targetEcts ?? "–"}</dd>
          <dt className="bp-row__sub">{t("thesisMaxAttempts")}</dt>
          <dd className="m-0">{program.thesisMaxAttempts}</dd>
        </dl>
      </Tile>

      <Tile className="gap-3">
        <TileTitle as="h2">{t("gradeScale")}</TileTitle>
        <GradeScaleEditor programId={program.id} initialScale={program.gradeScale} />
      </Tile>
    </div>
  )
}
