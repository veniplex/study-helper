"use client"

import { Check } from "lucide-react"
import { useTranslations } from "next-intl"
import type { GradingSystem } from "@/db/schema/studies"
import { formatGrade } from "@/lib/grades"
import { Tile, TileEyebrow, TileMeta, TileValue } from "@/components/bento"
import { Badge } from "@/components/ui/badge"

export type FinalGradeDTO = {
  grade: number | null
  percent: number | null
  passed: boolean | null
  attempt: number | null
  source: "assessment" | "legacy" | null
  bonus: {
    percentPoints: number
    gradeSteps: number
    conditionMet: boolean
    avgPercent: number
    completedShare: number
    gradedCount: number
    completedCount: number
  } | null
}

export type LegacyGradeDTO = {
  id: string
  value: string
  weight: string
  attempt: number
  gradedAt: string | null
  note: string | null
}

/**
 * Module-level grade summary as a tile: the final grade (weighted across all grade goals),
 * an aggregate bonus badge and access to legacy free-form grades. Per-goal attempts live in
 * the goal sheets.
 */
export function ModuleGradeSummaryCard({
  gradingSystem,
  final,
  legacyGrades,
  hasBonusGoal,
}: {
  gradingSystem: GradingSystem
  final: FinalGradeDTO
  legacyGrades: LegacyGradeDTO[]
  hasBonusGoal: boolean
}) {
  const t = useTranslations("studies.assessment")
  const tBonus = useTranslations("studies.bonus")

  const gradeDisplay =
    final.grade != null
      ? formatGrade(final.grade, gradingSystem)
      : final.passed == null
        ? "–"
        : final.passed
          ? t("passYes")
          : t("passNo")

  const showLegacy = legacyGrades.length > 0
  const showBonus = hasBonusGoal && final.bonus != null

  return (
    <Tile className="gap-2">
      <TileEyebrow>{t("title")}</TileEyebrow>
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <div>
          <TileMeta>{t("gradeLabel")}</TileMeta>
          <TileValue>{gradeDisplay}</TileValue>
        </div>
        {final.grade != null && final.percent != null && (
          <TileMeta className="tabular-nums">{Math.round(final.percent)} %</TileMeta>
        )}
      </div>
      {showBonus && final.bonus && (
        <div className="flex items-center justify-between gap-2">
          <span className="text-sm font-bold">{tBonus("title")}</span>
          <Badge variant={final.bonus.conditionMet ? "mint" : "outline"}>
            {final.bonus.conditionMet && <Check aria-hidden="true" />}
            {final.bonus.conditionMet ? tBonus("met") : tBonus("notMet")}
          </Badge>
        </div>
      )}
      {showLegacy && (
        <details className="text-sm">
          <summary className="bp-chip w-fit list-none">{t("legacy")}</summary>
          <ul className="m-0 mt-2 flex list-none flex-col gap-1 p-0">
            {legacyGrades.map((g) => (
              <li key={g.id} className="flex items-center gap-3 tabular-nums">
                <strong>{formatGrade(Number(g.value), gradingSystem)}</strong>
                <span className="bp-row__sub">×{Number(g.weight)}</span>
                {g.note && <span className="bp-row__sub">{g.note}</span>}
              </li>
            ))}
          </ul>
        </details>
      )}
    </Tile>
  )
}
