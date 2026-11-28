"use client"

import * as React from "react"
import { Plus } from "lucide-react"
import { useTranslations } from "next-intl"
import type { GoalType, GradingSystem } from "@/db/schema/studies"
import { List, Tile, TileMeta, TileTitle } from "@/components/bento"
import { Button } from "@/components/ui/button"
import { GoalDialog } from "@/components/studies/goal-dialog"
import {
  GOAL_ICON,
  GoalRow,
  type BonusProgressDTO,
  type GoalCardData,
  type GoalReadinessDTO,
} from "@/components/learn/goal-card"

/** Types offered as quick-setup chips (empty state). */
const CHIP_TYPES: GoalType[] = [
  "exam",
  "assignments",
  "term_paper",
  "presentation",
  "oral_exam",
  "project",
  "thesis",
]

type DialogState = { mode: "closed" } | { mode: "create"; type: GoalType }

/**
 * Goals and grades of a course as a list of rows; each row opens its details in a sheet.
 * The add button and the empty-state chips create a goal.
 */
export function ModuleGoalsCard({
  moduleId,
  basePath,
  cards,
  gradingSystem,
  stats,
  bonus,
  readiness,
}: {
  moduleId: string
  basePath: string
  cards: GoalCardData[]
  gradingSystem: GradingSystem
  stats: { dueCards: number; lastQuizScore: number | null }
  bonus: BonusProgressDTO | null
  readiness?: GoalReadinessDTO
}) {
  const t = useTranslations("goals")
  const [dialog, setDialog] = React.useState<DialogState>({ mode: "closed" })

  function onOpenChange(open: boolean) {
    if (!open) setDialog({ mode: "closed" })
  }

  const dialogEl = dialog.mode !== "closed" && (
    <GoalDialog
      key={`new-${dialog.type}`}
      moduleId={moduleId}
      defaultType={dialog.type}
      open
      onOpenChange={onOpenChange}
    />
  )

  if (cards.length === 0) {
    return (
      <Tile className="gap-3">
        <TileTitle>{t("cardTitle")}</TileTitle>
        <div>
          <p className="bp-row__title m-0">{t("emptyTitle")}</p>
          <TileMeta>{t("emptyPrompt")}</TileMeta>
        </div>
        <div className="flex flex-wrap gap-2">
          {CHIP_TYPES.map((gt) => {
            const Icon = GOAL_ICON[gt]
            return (
              <button
                key={gt}
                type="button"
                onClick={() => setDialog({ mode: "create", type: gt })}
                className="bp-chip"
              >
                <Icon className="size-4" aria-hidden="true" />
                {t(`types.${gt}`)}
              </button>
            )
          })}
        </div>
        {dialogEl}
      </Tile>
    )
  }

  return (
    <section aria-label={t("cardTitle")} className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-3 px-1">
        <h2 className="bp-tile__eyebrow m-0">{t("cardTitle")}</h2>
        <Button
          variant="outline"
          size="sm"
          onClick={() => setDialog({ mode: "create", type: "exam" })}
        >
          <Plus className="size-4" aria-hidden="true" />
          {t("add")}
        </Button>
      </div>
      <List>
        {cards.map((data) => (
          <GoalRow
            key={data.goal.id}
            moduleId={moduleId}
            basePath={basePath}
            data={data}
            gradingSystem={gradingSystem}
            stats={stats}
            bonus={bonus}
            readiness={readiness}
          />
        ))}
      </List>
      {dialogEl}
    </section>
  )
}
