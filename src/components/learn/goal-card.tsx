"use client"

import * as React from "react"
import {
  BookMarked,
  FileText,
  FolderKanban,
  GraduationCap,
  ListChecks,
  Mic,
  Pencil,
  Presentation,
  Target,
  Trash2,
} from "lucide-react"
import { useTranslations } from "next-intl"
import { useRouter } from "@/i18n/navigation"
import { deleteGoal } from "@/app/[locale]/(app)/studies/goal-actions"
import type { GoalGradingRole, GoalType, GradingSystem } from "@/db/schema/studies"
import { formatGrade } from "@/lib/grades"
import { Sheet } from "@/components/bento"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  GoalDetail,
  ReadinessBadge,
  type BonusProgressDTO,
  type GoalCardData,
  type GoalReadinessDTO,
} from "@/components/learn/goal-detail"
import { ConfirmDeleteDialog } from "@/components/studies/confirm-delete-dialog"
import { GoalDialog } from "@/components/studies/goal-dialog"

export type {
  AssignmentStatsDTO,
  BonusProgressDTO,
  GoalCardData,
  GoalReadinessDTO,
} from "@/components/learn/goal-detail"
export type { AttemptDTO, GoalResultDTO } from "@/components/learn/goal-attempts"

export const GOAL_ICON: Record<GoalType, React.ComponentType<{ className?: string }>> = {
  exam: GraduationCap,
  assignments: ListChecks,
  term_paper: FileText,
  presentation: Presentation,
  oral_exam: Mic,
  project: FolderKanban,
  thesis: BookMarked,
  other: Target,
}

const ROLE_BADGE_VARIANT: Record<GoalGradingRole, "default" | "secondary" | "outline"> = {
  grade: "default",
  bonus: "secondary",
  practice: "outline",
}

/** Whole-day difference from today to a "YYYY-MM-DD" date (negative = past). */
function daysUntil(dueDate: string): number {
  const today = new Date()
  today.setHours(0, 0, 0, 0)
  const [y, m, d] = dueDate.split("-").map(Number)
  // Malformed input stays NaN rather than turning into some default date that reads "overdue".
  if (y == null || m == null || d == null) return NaN
  const due = new Date(y, m - 1, d)
  return Math.round((due.getTime() - today.getTime()) / 86_400_000)
}

function useCountdown(dueDate: string | null) {
  const t = useTranslations("goalCard")
  if (!dueDate) return { label: t("countdown.none"), days: null as number | null }
  const days = daysUntil(dueDate)
  const label =
    days === 0
      ? t("countdown.today")
      : days > 0
        ? t("countdown.inDays", { days })
        : t("countdown.overdue", { days: -days })
  return { label, days }
}

/**
 * One goal as a 60px row (type, title, role, countdown, grade). Selecting it opens a sheet
 * with everything the old goal card held: readiness, attempts, assignments, bonus, plus
 * edit and delete.
 */
export function GoalRow({
  moduleId,
  basePath,
  data,
  gradingSystem,
  stats,
  bonus,
  readiness,
}: {
  moduleId: string
  basePath: string
  data: GoalCardData
  gradingSystem: GradingSystem
  stats: { dueCards: number; lastQuizScore: number | null }
  bonus: BonusProgressDTO | null
  readiness?: GoalReadinessDTO
}) {
  const t = useTranslations("goals")
  const tCommon = useTranslations("common")
  const tAssess = useTranslations("studies.assessment")
  const router = useRouter()
  const [sheetOpen, setSheetOpen] = React.useState(false)
  const [editing, setEditing] = React.useState(false)
  const [confirmOpen, setConfirmOpen] = React.useState(false)
  const { goal } = data
  const Icon = GOAL_ICON[goal.type]
  const title = goal.title || t(`types.${goal.type}`)
  const countdown = useCountdown(goal.dueDate)
  const isGrade = goal.gradingRole === "grade"
  const hasDate = goal.type !== "assignments" && goal.type !== "other"

  const gradeText = isGrade
    ? goal.passFail
      ? data.goalResult?.passed == null
        ? null
        : data.goalResult.passed
          ? tAssess("passYes")
          : tAssess("passNo")
      : data.goalResult?.grade != null
        ? formatGrade(data.goalResult.grade, gradingSystem)
        : null
    : null

  return (
    <>
      <button
        type="button"
        className="bp-row w-full cursor-pointer bg-transparent py-2 text-left"
        onClick={() => setSheetOpen(true)}
        aria-haspopup="dialog"
      >
        <span className="flex min-w-0 items-center gap-3">
          <span
            className="bg-surface-2 text-ink flex size-9 shrink-0 items-center justify-center rounded-full"
            aria-hidden="true"
          >
            <Icon className="size-4" />
          </span>
          <span className="bp-row__text">
            <span className="bp-row__title truncate">{title}</span>
            <span className="bp-row__sub truncate">
              {[t(`roles.${goal.gradingRole}`), hasDate || goal.dueDate ? countdown.label : null]
                .filter(Boolean)
                .join(" · ")}
            </span>
          </span>
        </span>
        <span className="bp-row__trail">
          {gradeText ? `${tAssess("gradeLabel")}: ${gradeText}` : ""}
        </span>
      </button>

      <Sheet
        open={sheetOpen}
        onOpenChange={setSheetOpen}
        title={title}
        className="max-h-[88dvh] overflow-y-auto sm:mx-auto sm:max-w-xl"
      >
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant={ROLE_BADGE_VARIANT[goal.gradingRole]}>
            {t(`roles.${goal.gradingRole}`)}
          </Badge>
          {(hasDate || goal.dueDate) && (
            <Badge variant={countdown.days != null && countdown.days < 0 ? "rose" : "outline"}>
              {countdown.label}
            </Badge>
          )}
          {readiness && (goal.type === "exam" || goal.type === "oral_exam") && (
            <ReadinessBadge status={readiness.status} />
          )}
          {gradeText && (
            <span className="text-sm font-bold tabular-nums">
              {tAssess("gradeLabel")}: {gradeText}
            </span>
          )}
        </div>
        <div className="flex flex-wrap gap-2">
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              setSheetOpen(false)
              setEditing(true)
            }}
          >
            <Pencil className="size-4" aria-hidden="true" />
            {tCommon("edit")}
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              setSheetOpen(false)
              setConfirmOpen(true)
            }}
          >
            <Trash2 className="size-4" aria-hidden="true" />
            {tCommon("delete")}
          </Button>
        </div>
        <GoalDetail
          basePath={basePath}
          data={data}
          gradingSystem={gradingSystem}
          stats={stats}
          bonus={bonus}
          readiness={readiness}
        />
      </Sheet>

      <ConfirmDeleteDialog
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        label={title}
        onConfirm={async () => {
          await deleteGoal(goal.id)
          router.refresh()
        }}
      />

      {editing && (
        <GoalDialog
          key={goal.id}
          moduleId={moduleId}
          goal={goal}
          open
          onOpenChange={(o) => !o && setEditing(false)}
        />
      )}
    </>
  )
}
