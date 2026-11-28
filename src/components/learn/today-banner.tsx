"use client"

import { useTranslations } from "next-intl"
import { Banner } from "@/components/bento"
import { Button } from "@/components/ui/button"
import { useRecompute } from "@/components/plan/use-recompute"

/**
 * Tells the student their plan can be rebalanced, in one sentence, with one button.
 * Same triggers as the old plan banners: the plan is out of date, or earlier sessions
 * are still open. No guilt: it says what the app will do.
 */
export function TodayPlanBanner({
  semesterId,
  missedCount,
}: {
  semesterId: string
  /** Sessions from earlier days still open; 0 means the plan is merely out of date. */
  missedCount: number
}) {
  const t = useTranslations("today.banner")
  const { recompute, computing } = useRecompute(semesterId)
  return (
    <Banner
      tone="warning"
      title={missedCount > 0 ? t("missedTitle") : t("staleTitle")}
      action={
        <Button size="sm" variant="onTile" disabled={computing} onClick={() => void recompute()}>
          {computing ? t("working") : t("action")}
        </Button>
      }
    >
      {missedCount > 0 ? t("missedText", { count: missedCount }) : t("staleText")}
    </Banner>
  )
}
