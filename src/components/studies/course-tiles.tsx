import { getFormatter, getTranslations } from "next-intl/server"
import type {
  CourseAssignmentInfo,
  CourseMaterialsInfo,
  CoursePlanInfo,
  CourseQuizInfo,
} from "@/lib/dashboard/course-overview"
import { Link } from "@/i18n/navigation"
import { ProgressBar, Tile, TileEyebrow, TileMeta, TileValue } from "@/components/bento"

const SMALL = "bp-half-phone no-underline"

/** Materials: how many, and whether any are still being processed. */
export async function MaterialsTile({ info, href }: { info: CourseMaterialsInfo; href: string }) {
  const t = await getTranslations("studies.overview.materials")
  const state =
    info.total === 0
      ? t("none")
      : info.failed > 0
        ? t("failed", { count: info.failed })
        : info.processing > 0
          ? t("processing", { count: info.processing })
          : t("ready")
  return (
    <Tile as={Link} href={href} span={2} className={SMALL}>
      <TileEyebrow>{t("eyebrow")}</TileEyebrow>
      <TileValue>{info.total}</TileValue>
      <TileMeta>{state}</TileMeta>
    </Tile>
  )
}

/** Cards due now across the course's decks. */
export async function CardsTile({
  due,
  total,
  href,
}: {
  due: number
  total: number
  href: string
}) {
  const t = await getTranslations("studies.overview.cards")
  return (
    <Tile as={Link} href={href} span={2} className={SMALL}>
      <TileEyebrow>{t("eyebrow")}</TileEyebrow>
      <TileValue>{due}</TileValue>
      <TileMeta>{total === 0 ? t("none") : t("of", { total })}</TileMeta>
    </Tile>
  )
}

/** Quizzes: the best finished score. */
export async function QuizzesTile({ info, href }: { info: CourseQuizInfo; href: string }) {
  const t = await getTranslations("studies.overview.quizzes")
  return (
    <Tile as={Link} href={href} span={2} className={SMALL}>
      <TileEyebrow>{t("eyebrow")}</TileEyebrow>
      <TileValue>{info.bestScore != null ? `${info.bestScore}%` : "–"}</TileValue>
      <TileMeta>
        {info.total === 0
          ? t("none")
          : info.bestScore != null
            ? t("best", { count: info.total })
            : t("noAttempt", { count: info.total })}
      </TileMeta>
    </Tile>
  )
}

/** Assignments still open, and the next one due. */
export async function AssignmentsTile({
  info,
  href,
}: {
  info: CourseAssignmentInfo
  href: string
}) {
  const t = await getTranslations("studies.overview.assignments")
  const format = await getFormatter()
  return (
    <Tile as={Link} href={href} span={2} className={`${SMALL} bp-tablet-full`}>
      <TileEyebrow>{t("eyebrow")}</TileEyebrow>
      <TileValue>{info.open}</TileValue>
      <TileMeta>
        {info.next
          ? t("next", {
              title: info.next.title,
              date: format.dateTime(new Date(`${info.next.dueDate}T12:00:00Z`), {
                day: "numeric",
                month: "short",
                timeZone: "UTC",
              }),
            })
          : info.open === 0
            ? t("none")
            : t("noDate")}
      </TileMeta>
    </Tile>
  )
}

/**
 * Plan progress. The existing plan has no learn, consolidate and simulate phases, so this
 * is a bar of finished tasks; a PhaseTimeline takes its place once the plan has phases.
 */
export async function PlanTile({ plan, href }: { plan: CoursePlanInfo; href: string }) {
  const t = await getTranslations("studies.overview.plan")
  const format = await getFormatter()
  const pct = plan.tasksTotal > 0 ? Math.round((plan.tasksDone / plan.tasksTotal) * 100) : 0
  return (
    <Tile as={Link} href={href} span={4} className="no-underline">
      <TileEyebrow>{t("eyebrow")}</TileEyebrow>
      {plan.tasksTotal > 0 ? (
        <>
          <TileValue>{pct}%</TileValue>
          <ProgressBar value={pct} label={t("progressLabel", { percent: pct })} />
          <TileMeta>{t("tasks", { done: plan.tasksDone, total: plan.tasksTotal })}</TileMeta>
        </>
      ) : (
        <TileMeta>{t("empty")}</TileMeta>
      )}
      {plan.nextSession && (
        <TileMeta>
          {t("next", {
            date: format.dateTime(new Date(`${plan.nextSession.date}T12:00:00Z`), {
              weekday: "short",
              day: "numeric",
              month: "short",
              timeZone: "UTC",
            }),
            time: plan.nextSession.startTime,
            minutes: plan.nextSession.minutes,
          })}
        </TileMeta>
      )}
    </Tile>
  )
}
