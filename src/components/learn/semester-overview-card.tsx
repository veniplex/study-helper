import { getFormatter, getTranslations } from "next-intl/server"
import { Settings } from "lucide-react"
import type { FinalGrade } from "@/lib/grades"
import { formatGrade, programAverageFromFinals } from "@/lib/grades"
import type { GradingSystem } from "@/db/schema/studies"
import type { SemesterModule } from "@/lib/studies/context"
import { Link } from "@/i18n/navigation"
import { StatTile } from "@/components/bento"
import { GradeGoal } from "@/components/learn/grade-goal"
import { SemesterModulesBoard, type BoardSemester } from "@/components/learn/semester-modules-board"
import { SemesterDialog } from "@/components/studies/semester-dialog"
import { buttonVariants } from "@/components/ui/button"
import { cn } from "@/lib/utils"

type SemesterRow = {
  id: string
  name: string
  startDate: string | null
  endDate: string | null
  modules: SemesterModule[]
}

/**
 * Grades and semesters: ECTS, average, course and semester counts as stat tiles, the target
 * grade simulator, and the board of courses per semester with grade and readiness.
 */
export async function SemesterOverviewCard({
  programId,
  gradingSystem,
  targetEcts,
  gradeGoal,
  semesters,
  finalGrades,
  preparedness,
  currentSemesterId,
}: {
  programId: string
  gradingSystem: GradingSystem
  targetEcts: number | null
  gradeGoal: string | null
  semesters: SemesterRow[]
  finalGrades: Map<string, FinalGrade>
  preparedness: Map<string, number | null>
  currentSemesterId: string | null
}) {
  const t = await getTranslations("dashboard")
  const tStudies = await getTranslations("studies")
  const tToday = await getTranslations("today.exam.state")
  const format = await getFormatter()

  const allModules = semesters.flatMap((s) => s.modules)
  const earnedEcts = allModules
    .filter((m) => m.status === "passed")
    .reduce((sum, m) => sum + (m.ects ?? 0), 0)
  const average = programAverageFromFinals(
    allModules.map((m) => ({ finalGrade: finalGrades.get(m.id)?.grade ?? null, ects: m.ects }))
  )
  const gradedEcts = allModules
    .filter((m) => finalGrades.get(m.id)?.grade != null)
    .reduce((sum, m) => sum + (m.ects ?? 0), 0)

  const stats: { label: string; value: string }[] = [
    {
      label: tStudies("stats.ects"),
      value: `${earnedEcts}${targetEcts ? ` / ${targetEcts}` : ""}`,
    },
    {
      label: tStudies("stats.average"),
      value: average != null ? formatGrade(average, gradingSystem) : "–",
    },
    { label: tStudies("stats.modules"), value: String(allModules.length) },
    { label: tStudies("stats.semesters"), value: String(semesters.length) },
  ]

  const gradeLabel = new Map<string, string>()
  for (const m of allModules) {
    const final = finalGrades.get(m.id)
    const grade = m.goals.find((g) => g.gradingRole === "grade") ?? m.goals[0]
    const passFail = grade?.passFail ?? false
    const label = !final
      ? "–"
      : passFail
        ? final.passed == null
          ? "–"
          : final.passed
            ? "✓"
            : "✗"
        : final.grade != null
          ? formatGrade(final.grade, gradingSystem)
          : "–"
    gradeLabel.set(m.id, label)
  }

  function dateRangeLabel(s: SemesterRow): string | null {
    if (!s.startDate && !s.endDate) return null
    const fmt = (d: string) => format.dateTime(new Date(d), { dateStyle: "medium" })
    if (s.startDate && s.endDate) return `${fmt(s.startDate)} – ${fmt(s.endDate)}`
    return fmt((s.startDate ?? s.endDate)!)
  }

  const boardSemesters: BoardSemester[] = semesters.map((s) => ({
    id: s.id,
    name: s.name,
    startDate: s.startDate,
    endDate: s.endDate,
    dateRangeLabel: dateRangeLabel(s),
    isCurrent: s.id === currentSemesterId,
    modules: s.modules,
  }))

  return (
    <section aria-label={t("semesterOverview")} className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-3 px-1">
        <h2 className="bp-tile__eyebrow m-0">{t("semesterOverview")}</h2>
        <div className="flex flex-wrap items-center gap-2">
          <Link
            href={`/studies/${programId}/settings`}
            className={cn(buttonVariants({ variant: "outline", size: "sm" }), "no-underline")}
          >
            <Settings className="size-4" aria-hidden="true" />
            {t("programSettings")}
          </Link>
          <SemesterDialog programId={programId} />
        </div>
      </div>
      <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
        {stats.map((s) => (
          <StatTile key={s.label} value={s.value} label={s.label} />
        ))}
      </div>
      {gradingSystem === "german" && targetEcts != null && targetEcts > gradedEcts && (
        <GradeGoal
          programId={programId}
          average={average}
          gradedEcts={gradedEcts}
          targetEcts={targetEcts}
          initialGoal={gradeGoal}
        />
      )}
      {semesters.length === 0 ? (
        <p className="bp-row__sub m-0 px-1">{t("noModules")}</p>
      ) : (
        <SemesterModulesBoard
          programId={programId}
          semesters={boardSemesters}
          gradeLabel={gradeLabel}
          preparedness={preparedness}
          labels={{
            course: t("columnCourse"),
            status: tStudies("module.status"),
            examType: tStudies("module.examType"),
            ects: tStudies("stats.ects"),
            grade: t("columnGrade"),
            prep: t("columnPreparedness"),
            noModules: t("noModules"),
            toPlan: t("toPlan"),
            currentSemester: t("currentSemester"),
            addCourse: tStudies("newModule"),
            reorder: t("reorder"),
            thesis: tStudies("module.thesisBadge"),
            readiness: {
              solid: tToday("solid"),
              shaky: tToday("shaky"),
              weak: tToday("weak"),
              new: tToday("new"),
            },
          }}
        />
      )}
    </section>
  )
}
