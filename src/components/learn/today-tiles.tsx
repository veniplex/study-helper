import { getLocale, getTranslations } from "next-intl/server"
import type { DashboardStats } from "@/lib/learning/stats-server"
import { formatDuration } from "@/lib/format-duration"
import { Link } from "@/i18n/navigation"
import { ProgressBar, Tile, TileEyebrow, TileMeta, TileValue, WeekBars } from "@/components/bento"

/** Short weekday labels, Monday first, in the UI language. */
export async function weekdayLabels(): Promise<string[]> {
  const locale = await getLocale()
  const fmt = new Intl.DateTimeFormat(locale, { weekday: "short", timeZone: "UTC" })
  // 2024-01-01 was a Monday.
  return Array.from({ length: 7 }, (_, i) => fmt.format(new Date(Date.UTC(2024, 0, 1 + i))))
}

/** Cards due now. Links to the due session when there are any. */
export async function DueCardsTile({ count }: { count: number }) {
  const t = await getTranslations("today.due")
  const body = (
    <>
      <TileEyebrow>{t("eyebrow")}</TileEyebrow>
      <TileValue>{count}</TileValue>
      <TileMeta>{count > 0 ? t("some") : t("none")}</TileMeta>
    </>
  )
  return count > 0 ? (
    <Tile as={Link} href="/study/due" span={2} className="no-underline">
      {body}
    </Tile>
  ) : (
    <Tile span={2}>{body}</Tile>
  )
}

/** This week: study time, streak and seven bars; the weekly goal when one is set. */
export async function WeekTile({
  stats,
}: {
  stats: Pick<DashboardStats, "weekByDay" | "weekMinutes" | "streak" | "weeklyGoalMinutes">
}) {
  const t = await getTranslations("today.week")
  const days = await weekdayLabels()
  const goal =
    stats.weeklyGoalMinutes && stats.weeklyGoalMinutes > 0 ? stats.weeklyGoalMinutes : null
  const label = t("barsLabel", {
    days: stats.weekByDay.map((m, i) => `${days[i]} ${formatDuration(m)}`).join(", "),
  })
  return (
    <Tile span={2} className="bp-tablet-full gap-2">
      <div className="flex items-start justify-between gap-3">
        <div>
          <TileEyebrow>{t("eyebrow")}</TileEyebrow>
          <TileValue>{formatDuration(stats.weekMinutes)}</TileValue>
        </div>
        <TileMeta className="text-right">{t("streak", { count: stats.streak })}</TileMeta>
      </div>
      <WeekBars values={stats.weekByDay} days={days} label={label} />
      {goal && (
        <>
          <ProgressBar
            value={Math.min(100, (stats.weekMinutes / goal) * 100)}
            label={t("goalLabel", {
              done: formatDuration(stats.weekMinutes),
              goal: formatDuration(goal),
            })}
          />
          <TileMeta>
            {t("goal", { done: formatDuration(stats.weekMinutes), goal: formatDuration(goal) })}
          </TileMeta>
        </>
      )}
    </Tile>
  )
}
