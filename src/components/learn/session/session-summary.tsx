"use client"

import * as React from "react"
import { useTranslations } from "next-intl"
import { StatRow, StatTile, Tile, TileEyebrow, TileMeta, TileValue, TopBar } from "@/components/bento"
import { Link } from "@/i18n/navigation"
import { AnalyzeButton } from "@/components/learn/analyze-button"
import { buttonVariants } from "@/components/ui/button"
import type { ReviewRating } from "@/lib/learning/fsrs"
import { cn } from "@/lib/utils"
import type { ReturnBuckets } from "./intervals"

/** What the server knows about the learner's next move, computed when the session opened. */
export type SessionNext = {
  /** Due cards that were not part of this session. */
  moreDue: number
  /** The first open planned session of today, if any. */
  plannedHref: string | null
}

export type SummaryProps = {
  counts: Record<ReviewRating, number>
  reviewed: number
  minutes: number
  returns: ReturnBuckets
  next: SessionNext
  /** The deck (or the course) this session came from; null for the global due session. */
  originHref: string | null
  moduleId?: string
  /** Starts the next batch of due cards when this page is already the due session. */
  onContinue?: () => void
  /** Undo toast and error banners render under the content. */
  children?: React.ReactNode
}

const RATINGS = [
  [1, "again"],
  [2, "hard"],
  [3, "good"],
  [4, "easy"],
] as const

/**
 * The end of a card session: one number, how it was rated, what comes back when, and exactly
 * one primary next step (more due cards, else the next planned session, else Today).
 */
export function SessionSummary({
  counts,
  reviewed,
  minutes,
  returns,
  next,
  originHref,
  moduleId,
  onContinue,
  children,
}: SummaryProps) {
  const t = useTranslations("learnSession.summary")
  const tRate = useTranslations("learn.decks")

  const primaryClass = cn(buttonVariants({ variant: "accent", size: "lg" }), "w-full no-underline")
  const primary =
    next.moreDue > 0 ? (
      onContinue ? (
        <button type="button" className={primaryClass} onClick={onContinue}>
          {t("nextMore", { count: next.moreDue })}
        </button>
      ) : (
        <Link href="/study/due" className={primaryClass}>
          {t("nextMore", { count: next.moreDue })}
        </Link>
      )
    ) : next.plannedHref ? (
      <Link href={next.plannedHref} className={primaryClass}>
        {t("nextPlanned")}
      </Link>
    ) : (
      <Link href="/" className={primaryClass}>
        {t("nextToday")}
      </Link>
    )

  // The secondary link goes to where the session came from; the primary may already be Today.
  const secondary =
    originHref != null ? (
      <Link href={originHref} className={cn(buttonVariants({ variant: "outline" }), "no-underline")}>
        {t("backToDeck")}
      </Link>
    ) : next.moreDue > 0 || next.plannedHref ? (
      <Link href="/" className={cn(buttonVariants({ variant: "outline" }), "no-underline")}>
        {t("backToToday")}
      </Link>
    ) : null

  const returnLines = [
    returns.today > 0 ? t("returnsToday", { count: returns.today }) : null,
    returns.tomorrow > 0 ? t("returnsTomorrow", { count: returns.tomorrow }) : null,
    returns.later > 0 ? t("returnsLater", { count: returns.later }) : null,
  ].filter((line): line is string => line != null)

  return (
    <div className="bp-session">
      <TopBar title={t("eyebrow")} />
      <Tile tone="inverse" className="gap-2">
        <TileEyebrow>{t("cardsReviewed", { count: reviewed })}</TileEyebrow>
        <TileValue xl>{reviewed}</TileValue>
        <TileMeta>{t("minutes", { minutes })}</TileMeta>
      </Tile>

      <section aria-label={t("splitLabel")}>
        <StatRow>
          {RATINGS.map(([rating, key]) => (
            <StatTile key={key} value={counts[rating]} label={tRate(key)} />
          ))}
        </StatRow>
      </section>

      {returnLines.length > 0 && (
        <Tile tone="surface" className="gap-1">
          <ul className="m-0 flex list-none flex-col gap-1 p-0 bp-text-md">
            {returnLines.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </Tile>
      )}

      <div className="flex flex-col gap-3">
        {primary}
        <div className="flex flex-wrap items-center justify-center gap-2">
          {secondary}
          {moduleId && reviewed > 0 && <AnalyzeButton moduleId={moduleId} />}
        </div>
      </div>
      {children}
    </div>
  )
}
