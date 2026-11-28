import { getFormatter, getTranslations } from "next-intl/server"
import type { Readiness } from "@/lib/plan/readiness"
import { readinessState } from "@/lib/dashboard/readiness-word"
import { Link } from "@/i18n/navigation"
import { ProgressBar, Tile, TileEyebrow, TileMeta, TileValue, type Span } from "@/components/bento"
import { Badge } from "@/components/ui/badge"

export type CourseExam = {
  courseName: string
  /** Day key of the exam. */
  date: string
  daysLeft: number
  /** Exam goal title, e.g. "Written exam"; null falls back to a generic word. */
  title: string | null
  oral: boolean
  /** 0 to 100 from quiz results and card progress; null without data. */
  preparedness: number | null
  /** Traffic light from the plan; null without a plan. */
  planStatus: Readiness | null
  /** Where the tile leads. */
  href: string
  /** Extra line, e.g. "Attempt 1 of 3 · bonus met". */
  extra?: string | null
}

/**
 * The nearest exam (peach, the colour that always means "nearest exam"): days left, date,
 * course and readiness as a number, a bar and a word, so it never rests on colour alone.
 * Used on Today and on a course's overview.
 */
export async function CourseExamTile({
  exam,
  span,
  eyebrow,
}: {
  exam: CourseExam
  span?: Span
  /** Replaces the course name above the countdown, for a screen that is already about one course. */
  eyebrow?: string
}) {
  const t = await getTranslations("today.exam")
  const format = await getFormatter()
  const dateLabel = format.dateTime(new Date(`${exam.date}T12:00:00Z`), {
    day: "numeric",
    month: "short",
    timeZone: "UTC",
  })
  const kind = exam.title || (exam.oral ? t("oral") : t("written"))
  // The plan's traffic light when there is a plan; else the mastery word for the quiz and card data.
  const word = exam.planStatus
    ? t(`status.${exam.planStatus}`)
    : exam.preparedness != null
      ? t(`state.${readinessState(exam.preparedness)}`)
      : t("status.noData")

  return (
    <Tile as={Link} href={exam.href} tone="peach" span={span} className="gap-2 no-underline">
      <div className="flex items-center justify-between gap-2">
        <TileEyebrow>{eyebrow ?? exam.courseName}</TileEyebrow>
        <Badge variant="onTile">{t("daysLeft", { count: exam.daysLeft })}</Badge>
      </div>
      <TileValue>{exam.preparedness != null ? `${Math.round(exam.preparedness)}%` : "–"}</TileValue>
      <ProgressBar
        value={exam.preparedness ?? 0}
        label={
          exam.preparedness != null
            ? t("readinessLabel", { percent: Math.round(exam.preparedness) })
            : t("readinessNone")
        }
        onTile
      />
      <TileMeta>{`${kind} · ${dateLabel}`}</TileMeta>
      <TileMeta>{`${t("readiness")}: ${word}`}</TileMeta>
      {exam.extra && <TileMeta>{exam.extra}</TileMeta>}
    </Tile>
  )
}
