import { getFormatter, getTranslations } from "next-intl/server"
import type { DashboardStats } from "@/lib/learning/stats-server"
import { formatDuration } from "@/lib/format-duration"
import {
  ProgressBar,
  StatTile,
  Tile,
  TileEyebrow,
  TileMeta,
  TileValue,
  WeekBars,
} from "@/components/bento"
import { weekdayLabels } from "@/components/learn/today-tiles"
import { ModuleDisc } from "@/components/studies/module-disc"
import { cn } from "@/lib/utils"

/** Heat levels as steps of the accent colour (opacity), 0 = no activity. */
const HEAT_CLASS = [
  "bg-surface-2",
  "bg-accent-brand/25",
  "bg-accent-brand/50",
  "bg-accent-brand/75",
  "bg-accent-brand",
] as const

function heatLevel(count: number): 0 | 1 | 2 | 3 | 4 {
  if (count <= 0) return 0
  if (count < 3) return 1
  if (count < 8) return 2
  if (count < 15) return 3
  return 4
}

/** The one big number of Insights: study time this week, with the days as bars. */
export async function StudyWeekTile({ stats }: { stats: DashboardStats }) {
  const t = await getTranslations("stats")
  const days = await weekdayLabels()
  const goal =
    stats.weeklyGoalMinutes && stats.weeklyGoalMinutes > 0 ? stats.weeklyGoalMinutes : null
  return (
    <Tile span={4} className="gap-3">
      <TileEyebrow>{t("weekTime")}</TileEyebrow>
      <div className="flex items-baseline gap-2">
        <TileValue xl>{stats.weekMinutes}</TileValue>
        <span className="bp-tile__title">{t("minutes")}</span>
      </div>
      <WeekBars
        values={stats.weekByDay}
        days={days}
        label={t("barsLabel", {
          days: stats.weekByDay.map((m, i) => `${days[i]} ${formatDuration(m)}`).join(", "),
        })}
      />
      {goal && (
        <>
          <ProgressBar
            value={Math.min(100, (stats.weekMinutes / goal) * 100)}
            label={t("weeklyGoalLabel")}
          />
          <TileMeta>
            {t("goalText", {
              done: formatDuration(stats.weekMinutes),
              goal: formatDuration(goal),
            })}
          </TileMeta>
        </>
      )}
    </Tile>
  )
}

/** The course that took most study time in the last 30 days. */
export async function TopCourseTile({ stats }: { stats: DashboardStats }) {
  const t = await getTranslations("stats")
  const top = stats.topModule
  return (
    <Tile span={2} className="gap-2">
      <TileEyebrow>{t("topModuleLabel")}</TileEyebrow>
      {top ? (
        <>
          <ModuleDisc icon={top.icon} name={top.name} size="lg" showInitial />
          <div className="bp-tile__title text-xl break-words">{top.name}</div>
          <TileMeta>{formatDuration(top.minutes)}</TileMeta>
        </>
      ) : (
        <TileMeta>{t("noTopModule")}</TileMeta>
      )}
    </Tile>
  )
}

/** Cards reviewed, quiz average, streak and study time of the month as four stat tiles. */
export async function InsightStats({ stats }: { stats: DashboardStats }) {
  const t = await getTranslations("stats")
  return (
    <div className="bp-col-full grid grid-cols-2 gap-2 md:grid-cols-4">
      <StatTile value={stats.weekReviews} label={t("cardsReviewed")} />
      <StatTile
        value={stats.avgQuizScore30d != null ? `${stats.avgQuizScore30d}%` : t("none")}
        label={t("avgQuizLabel")}
      />
      <StatTile
        value={`${stats.streak} ${t("days", { count: stats.streak })}`}
        label={t("streakLabel")}
      />
      <StatTile value={formatDuration(stats.monthMinutes)} label={t("monthTimeLabel")} />
    </div>
  )
}

/**
 * Activity of the last 26 weeks: one square per day, the accent colour in four opacity steps.
 * The squares are decoration; the sentence below and the label carry the numbers.
 */
export async function ActivityHeatmap({ stats }: { stats: DashboardStats }) {
  const t = await getTranslations("stats")
  const format = await getFormatter()

  const weeks: (typeof stats.heatmap)[] = []
  for (let i = 0; i < stats.heatmap.length; i += 7) weeks.push(stats.heatmap.slice(i, i + 7))

  const activeDays = stats.heatmap.filter((c) => c.count > 0).length
  const total = stats.heatmap.reduce((sum, c) => sum + c.count, 0)
  const best = stats.heatmap.reduce((a, b) => (b.count > a.count ? b : a), stats.heatmap[0]!)
  const summary =
    total === 0
      ? t("heatmapEmpty", { weeks: weeks.length })
      : t("heatmapSummary", {
          weeks: weeks.length,
          activities: total,
          days: activeDays,
          best: format.dateTime(new Date(`${best.date}T12:00:00Z`), {
            day: "numeric",
            month: "short",
            timeZone: "UTC",
          }),
          bestCount: best.count,
        })

  return (
    <Tile span="full" className="gap-3">
      <TileEyebrow>{t("title")}</TileEyebrow>
      <div role="img" aria-label={summary} className="flex max-w-[44rem] flex-col gap-1">
        {/* Month labels: at the week where a new month starts */}
        <div className="flex gap-[3px]" aria-hidden="true">
          {weeks.map((week, i) => {
            const month = new Date(`${week[0]!.date}T12:00:00Z`).getUTCMonth()
            const prev = i > 0 ? new Date(`${weeks[i - 1]![0]!.date}T12:00:00Z`).getUTCMonth() : -1
            // A month that ends one week after the grid starts would crowd the next label.
            const next = weeks[1] ? new Date(`${weeks[1][0]!.date}T12:00:00Z`).getUTCMonth() : month
            if (i === 0 && next !== month) return <span key={i} className="min-w-0 flex-1" />
            return (
              <span
                key={i}
                className="text-muted-foreground min-w-0 flex-1 overflow-visible text-xs leading-4 whitespace-nowrap"
              >
                {month !== prev
                  ? format.dateTime(new Date(`${week[0]!.date}T12:00:00Z`), {
                      month: "short",
                      timeZone: "UTC",
                    })
                  : ""}
              </span>
            )
          })}
        </div>
        <div className="flex w-full gap-[3px]" aria-hidden="true">
          {weeks.map((week, i) => (
            <div key={i} className="flex min-w-0 flex-1 flex-col gap-[3px]">
              {week.map((cell) => (
                <div
                  key={cell.date}
                  title={`${cell.date}: ${t("activities", { count: cell.count })}`}
                  className={cn(
                    "aspect-square w-full rounded-[3px]",
                    HEAT_CLASS[heatLevel(cell.count)]
                  )}
                />
              ))}
            </div>
          ))}
        </div>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <TileMeta>{summary}</TileMeta>
        <div className="flex items-center gap-1" aria-hidden="true">
          <span className="bp-row__sub mr-1">{t("less")}</span>
          {HEAT_CLASS.map((c, i) => (
            <span key={i} className={cn("size-3 rounded-[3px]", c)} />
          ))}
          <span className="bp-row__sub ml-1">{t("more")}</span>
        </div>
      </div>
    </Tile>
  )
}
