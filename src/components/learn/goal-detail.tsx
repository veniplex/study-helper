"use client"

import * as React from "react"
import { Check, ClipboardList, FileText, Settings2 } from "lucide-react"
import { useFormatter, useTranslations } from "next-intl"
import { Link } from "@/i18n/navigation"
import type { GradingSystem } from "@/db/schema/studies"
import type { Readiness } from "@/lib/plan/readiness"
import type { ScheduleWarning } from "@/lib/plan/scheduler"
import { Banner, ProgressBar, StatRow, StatTile } from "@/components/bento"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { GoalAttempts, type AttemptDTO, type GoalResultDTO } from "@/components/learn/goal-attempts"
import type { GoalData } from "@/components/studies/goal-dialog"

/** Module-level bonus progress (from getModuleFinalGrade, final.bonus). */
export type BonusProgressDTO = {
  percentPoints: number
  gradeSteps: number
  conditionMet: boolean
  avgPercent: number
  completedShare: number
  gradedCount: number
  completedCount: number
}

/** Assignment roll-up for an assignments goal. */
export type AssignmentStatsDTO = {
  open: number
  submitted: number
  graded: number
  nextDue: { title: string; dueDate: string } | null
}

export type GoalCardData = {
  goal: GoalData & { id: string }
  attempts: AttemptDTO[]
  goalResult: GoalResultDTO | null
  assignmentStats: AssignmentStatsDTO | null
}

/**
 * Exam readiness: the traffic light plus any persisted scheduler warnings for the module.
 * `null` means there is no plan or availability yet, so a neutral "set up your plan" hint
 * shows instead of a light.
 */
export type GoalReadinessDTO = {
  status: Readiness
  warningKinds: ScheduleWarning["kind"][]
} | null

const READINESS_BADGE = { on_track: "mint", at_risk: "lemon", unreachable: "rose" } as const

/** The readiness word as a badge. The word carries the meaning, the colour only supports it. */
export function ReadinessBadge({ status }: { status: Readiness }) {
  const t = useTranslations("today.exam.status")
  return <Badge variant={READINESS_BADGE[status]}>{t(status)}</Badge>
}

function BonusBar({
  label,
  value,
  target,
}: {
  label: string
  value: number
  target: number | null
}) {
  const tBonus = useTranslations("studies.bonus")
  const met = target == null || value >= target
  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center justify-between gap-2 text-sm">
        <span>{label}</span>
        <span className="font-bold tabular-nums">
          {Math.round(value)} %{target != null && ` / ${Math.round(target)} %`}
          {" · "}
          {met ? tBonus("reached") : tBonus("open")}
        </span>
      </div>
      <ProgressBar value={value} label={`${label}: ${Math.round(value)} %`} />
    </div>
  )
}

/** Persisted scheduler warnings, in words, on an exam goal. */
function ReadinessWarnings({ kinds }: { kinds: ScheduleWarning["kind"][] }) {
  const t = useTranslations("plan")
  const tCard = useTranslations("goalCard")
  const unique = [...new Set(kinds)]
  if (unique.length === 0) return null
  return (
    <div className="flex flex-col gap-2">
      {unique.map((kind) => (
        <Banner key={kind} tone="warning" title={tCard("warningTitle")}>
          {t(`warningText.${kind}`)}
        </Banner>
      ))}
    </div>
  )
}

/**
 * Body of a goal's detail sheet. What the goal card used to show for each goal type:
 * readiness and attempts for exams, assignment counts and bonus for assignments, the
 * write-up link for papers, the checklist for presentations.
 */
export function GoalDetail({
  basePath,
  data,
  gradingSystem,
  stats,
  bonus,
  readiness,
}: {
  basePath: string
  data: GoalCardData
  gradingSystem: GradingSystem
  stats: { dueCards: number; lastQuizScore: number | null }
  bonus: BonusProgressDTO | null
  readiness?: GoalReadinessDTO
}) {
  const t = useTranslations("goalCard")
  const tPlan = useTranslations("plan.readiness")
  const tBonus = useTranslations("studies.bonus")
  const format = useFormatter()
  const { goal } = data
  const showAttempts = goal.gradingRole === "grade"

  const attempts = showAttempts ? (
    <GoalAttempts
      goalId={goal.id}
      maxAttempts={goal.maxAttempts}
      passFail={goal.passFail}
      gradingSystem={gradingSystem}
      attempts={data.attempts}
      goalResult={data.goalResult}
    />
  ) : null

  if (goal.type === "exam" || goal.type === "oral_exam") {
    return (
      <div className="flex flex-col gap-4">
        <div className="flex flex-col gap-2">
          <h3 className="bp-row__title m-0">{t("readiness")}</h3>
          <StatRow columns={2}>
            <Link href={`${basePath}/decks`} className="no-underline">
              <StatTile value={stats.dueCards} label={t("dueCards")} className="bg-surface-2!" />
            </Link>
            <StatTile
              value={stats.lastQuizScore != null ? `${stats.lastQuizScore}%` : t("noScore")}
              label={t("lastScore")}
              className="bg-surface-2!"
            />
          </StatRow>
        </div>
        {readiness ? (
          <ReadinessWarnings kinds={readiness.warningKinds} />
        ) : (
          <div>
            <Button
              variant="outline"
              size="sm"
              nativeButton={false}
              render={<Link href={`${basePath}/plan`} />}
            >
              <Settings2 className="size-4" aria-hidden="true" />
              {tPlan("setupHint")}
            </Button>
          </div>
        )}
        {attempts}
      </div>
    )
  }

  if (goal.type === "assignments") {
    const s = data.assignmentStats
    const showBonus = goal.gradingRole === "bonus" && goal.config.bonus?.type !== "none" && bonus
    return (
      <div className="flex flex-col gap-4">
        <StatRow columns={3}>
          {(["open", "submitted", "graded"] as const).map((k) => (
            <StatTile
              key={k}
              value={s ? s[k] : 0}
              label={t(`assignmentStatus.${k}`)}
              className="bg-surface-2!"
            />
          ))}
        </StatRow>
        {goal.config.expectedCount != null && (
          <p className="bp-row__sub m-0">
            {t("expectedCount", { count: goal.config.expectedCount })}
          </p>
        )}
        {s?.nextDue && (
          <p className="m-0 text-sm">
            <span className="bp-row__sub">{t("nextDue")}: </span>
            <strong>{s.nextDue.title}</strong>{" "}
            <span className="bp-row__sub">
              ({format.dateTime(new Date(s.nextDue.dueDate), { dateStyle: "medium" })})
            </span>
          </p>
        )}
        {showBonus && bonus && (
          <div className="bg-surface-2 flex flex-col gap-3 rounded-lg p-4">
            <div className="flex items-center justify-between gap-2">
              <strong className="text-sm">{tBonus("title")}</strong>
              <Badge variant={bonus.conditionMet ? "mint" : "outline"}>
                {bonus.conditionMet && <Check aria-hidden="true" />}
                {bonus.conditionMet ? tBonus("met") : tBonus("notMet")}
              </Badge>
            </div>
            <BonusBar
              label={tBonus("avg")}
              value={bonus.avgPercent}
              target={goal.config.bonus?.minAvgPercent ?? null}
            />
            <BonusBar
              label={tBonus("share")}
              value={bonus.completedShare * 100}
              target={
                goal.config.bonus?.minCompletedShare != null
                  ? goal.config.bonus.minCompletedShare * 100
                  : null
              }
            />
          </div>
        )}
        <div>
          <Button
            variant="outline"
            size="sm"
            nativeButton={false}
            render={<Link href={`${basePath}/assignments`} />}
          >
            <ClipboardList className="size-4" aria-hidden="true" />
            {t("toAssignments")}
          </Button>
        </div>
      </div>
    )
  }

  if (goal.type === "term_paper" || goal.type === "thesis") {
    return (
      <div className="flex flex-col gap-4">
        <div>
          <Button
            variant="outline"
            size="sm"
            nativeButton={false}
            render={<Link href={`${basePath}/paper`} />}
          >
            <FileText className="size-4" aria-hidden="true" />
            {t("openWriteup")}
          </Button>
        </div>
        {attempts}
      </div>
    )
  }

  if (goal.type === "presentation") {
    const items = ["outline", "slides", "rehearse", "timing"] as const
    return (
      <div className="flex flex-col gap-4">
        {goal.config.durationMinutes != null && (
          <p className="bp-row__sub m-0">
            {t("duration", { minutes: goal.config.durationMinutes })}
          </p>
        )}
        <div className="flex flex-col gap-1.5">
          <h3 className="bp-row__title m-0">{t("checklist")}</h3>
          <ul className="m-0 flex list-none flex-col gap-1 p-0">
            {items.map((it) => (
              <li key={it} className="flex min-h-9 items-center gap-2 text-sm">
                <span
                  className="size-4 shrink-0 rounded-sm border-2 border-[var(--border-strong)]"
                  aria-hidden="true"
                />
                {t(`checklistItems.${it}`)}
              </li>
            ))}
          </ul>
        </div>
      </div>
    )
  }

  return attempts
}
