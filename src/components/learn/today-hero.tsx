import { getTranslations } from "next-intl/server"
import { Link } from "@/i18n/navigation"
import { Tile, TileEyebrow, TileMeta, TileValue } from "@/components/bento"
import { buttonVariants } from "@/components/ui/button"
import { cn } from "@/lib/utils"

/**
 * The one big number of the Today screen: the minutes in today's queue, one primary
 * button, and one line saying what the minutes are made of. With an empty queue the hero
 * gives way to a calm "Done" tile that offers one optional next step.
 */
export async function TodayHero({
  minutes,
  dueCards,
  openSessions,
  startHref,
  nextStepHref,
  namespace = "today.hero",
}: {
  minutes: number
  dueCards: number
  openSessions: number
  /** Where "Start session" goes; null when nothing is queued. */
  startHref: string | null
  /** Optional step offered when the day is done. */
  nextStepHref: string
  /** Message namespace with the same keys, so a course can word the hero its own way. */
  namespace?: "today.hero" | "studies.overview.hero"
}) {
  const t = await getTranslations(namespace)

  if (minutes <= 0 || !startHref) {
    return (
      <Tile tone="mint" span={4} className="justify-between gap-3">
        <TileEyebrow>{t("doneEyebrow")}</TileEyebrow>
        <TileValue xl>{t("done")}</TileValue>
        <TileMeta>{t("doneText")}</TileMeta>
        <div>
          <Link
            href={nextStepHref}
            className={cn(buttonVariants({ variant: "outline", size: "sm" }), "no-underline")}
          >
            {t("nextStep")}
          </Link>
        </div>
      </Tile>
    )
  }

  const parts = [
    dueCards > 0 ? t("cards", { count: dueCards }) : null,
    openSessions > 0 ? t("sessions", { count: openSessions }) : null,
  ].filter(Boolean)

  return (
    <Tile tone="inverse" span={4} className="justify-between gap-3">
      <TileEyebrow>{t("eyebrow")}</TileEyebrow>
      <div className="flex items-baseline gap-2">
        <TileValue xl>{minutes}</TileValue>
        <span className="bp-tile__title">{t("minutes")}</span>
      </div>
      <TileMeta>{parts.join(" · ")}</TileMeta>
      <div>
        <Link
          href={startHref}
          className={cn(buttonVariants({ variant: "accent" }), "no-underline")}
        >
          {t("start")}
        </Link>
      </div>
    </Tile>
  )
}
