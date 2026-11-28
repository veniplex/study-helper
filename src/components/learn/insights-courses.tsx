import { getTranslations } from "next-intl/server"
import { readinessState } from "@/lib/dashboard/readiness-word"
import { Link } from "@/i18n/navigation"
import { List, ProgressBar } from "@/components/bento"
import { ModuleDisc } from "@/components/studies/module-disc"

export type CourseReadinessRow = {
  id: string
  programId: string
  name: string
  icon: string | null
  /** 0 to 100; null without quiz or card data. */
  preparedness: number | null
  dueCards: number
  /** Days to the next exam; null without one. */
  examDaysLeft: number | null
}

/**
 * Per-course readiness as list rows: a bar, the percentage and the mastery word, so the state
 * never rests on the bar alone. Each row opens the course.
 */
export async function CourseReadinessList({ rows }: { rows: CourseReadinessRow[] }) {
  const t = await getTranslations("insights.courses")
  const tState = await getTranslations("today.exam.state")
  return (
    <section aria-label={t("title")} className="flex flex-col gap-2">
      <h2 className="bp-tile__eyebrow m-0 px-1">{t("title")}</h2>
      <List>
        {rows.length === 0 ? (
          <div className="bp-row">
            <span className="bp-row__sub">{t("empty")}</span>
          </div>
        ) : (
          rows.map((r) => {
            const state = readinessState(r.preparedness)
            const sub = [
              tState(state),
              r.examDaysLeft != null ? t("examIn", { count: r.examDaysLeft }) : null,
              r.dueCards > 0 ? t("due", { count: r.dueCards }) : null,
            ]
              .filter(Boolean)
              .join(" · ")
            return (
              <Link
                key={r.id}
                href={`/studies/${r.programId}/${r.id}`}
                className="bp-row min-h-16 no-underline"
              >
                <span className="flex min-w-0 items-center gap-3">
                  <ModuleDisc icon={r.icon} name={r.name} size="sm" />
                  <span className="bp-row__text">
                    <span className="bp-row__title truncate">{r.name}</span>
                    <span className="bp-row__sub truncate">{sub}</span>
                  </span>
                </span>
                <span className="flex w-28 shrink-0 flex-col gap-1 sm:w-40">
                  <span className="bp-row__trail text-right text-ink">
                    {r.preparedness != null ? `${r.preparedness}%` : "–"}
                  </span>
                  <ProgressBar
                    value={r.preparedness ?? 0}
                    label={`${r.name}: ${t("readiness")} ${r.preparedness ?? 0} %`}
                  />
                </span>
              </Link>
            )
          })
        )}
      </List>
    </section>
  )
}
