"use client"

import * as React from "react"
import { Loader2, Pencil, Plus, Trash2 } from "lucide-react"
import { useFormatter, useTranslations } from "next-intl"
import { useActionErrorToast } from "@/components/action-error-toast"
import { useRouter } from "@/i18n/navigation"
import { addAttempt, deleteAttempt, updateAttempt } from "@/app/[locale]/(app)/studies/goal-actions"
import type { GradingSystem } from "@/db/schema/studies"
import { formatGrade } from "@/lib/grades"
import { IconButton } from "@/components/bento"
import { FormDialog } from "@/components/form-dialog"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Switch } from "@/components/ui/switch"

export type AttemptDTO = {
  id: string
  attempt: number
  resultPercent: string | null
  date: string | null
  passed: boolean | null
  note: string | null
}

/** A single grade goal's result from its latest attempt (serializable). */
export type GoalResultDTO = {
  grade: number | null
  percent: number | null
  passed: boolean | null
  attempt: number | null
}

/** Attempts of a grade goal: list, add, edit and delete, with the per-attempt grade. */
export function GoalAttempts({
  goalId,
  maxAttempts,
  passFail,
  gradingSystem,
  attempts,
  goalResult,
}: {
  goalId: string
  maxAttempts: number
  passFail: boolean
  gradingSystem: GradingSystem
  attempts: AttemptDTO[]
  goalResult: GoalResultDTO | null
}) {
  const t = useTranslations("studies.assessment")
  const format = useFormatter()
  const router = useRouter()

  const [open, setOpen] = React.useState(false)
  const [editing, setEditing] = React.useState<AttemptDTO | null>(null)
  const [passed, setPassed] = React.useState(false)
  const showError = useActionErrorToast()
  // Disable the row's button while the action is in flight so rapid taps can't double-fire.
  const [isDeleting, startDelete] = React.useTransition()
  const [deletingId, setDeletingId] = React.useState<string | null>(null)

  const atMax = attempts.length >= maxAttempts

  function openNew() {
    setEditing(null)
    setPassed(false)
    setOpen(true)
  }
  function openEdit(a: AttemptDTO) {
    setEditing(a)
    setPassed(a.passed ?? false)
    setOpen(true)
  }

  function onDelete(id: string) {
    if (isDeleting) return
    setDeletingId(id)
    startDelete(async () => {
      try {
        await deleteAttempt(id)
        router.refresh()
      } catch (error) {
        showError(error)
      }
    })
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center justify-between gap-2">
        <span className="bp-row__sub">
          {t("attemptOf", { n: attempts.length, max: maxAttempts })}
        </span>
        <Button variant="outline" size="sm" onClick={openNew} disabled={atMax}>
          <Plus className="size-4" aria-hidden="true" />
          {t("addAttempt")}
        </Button>
      </div>

      {attempts.length === 0 ? (
        <p className="bp-row__sub m-0">{t("noAttempts")}</p>
      ) : (
        <ul className="m-0 flex list-none flex-col gap-2 p-0">
          {attempts.map((a) => {
            const rowDeleting = isDeleting && deletingId === a.id
            return (
              <li key={a.id} className="bg-surface-2 rounded-lg px-4 py-3 text-sm">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-bold tabular-nums">
                    {t("attemptCol")} {a.attempt}
                  </span>
                  <span className="inline-flex">
                    <IconButton
                      label={`${t("editAttempt")}: ${a.attempt}`}
                      onClick={() => openEdit(a)}
                    >
                      <Pencil className="size-5" aria-hidden="true" />
                    </IconButton>
                    <IconButton
                      label={`${t("deleteAttempt")}: ${a.attempt}`}
                      disabled={rowDeleting}
                      onClick={() => onDelete(a.id)}
                    >
                      {rowDeleting ? (
                        <Loader2 className="size-5 animate-spin" aria-hidden="true" />
                      ) : (
                        <Trash2 className="size-5" aria-hidden="true" />
                      )}
                    </IconButton>
                  </span>
                </div>
                <dl className="m-0 mt-1 grid grid-cols-2 gap-x-4 gap-y-2 sm:grid-cols-4">
                  <div>
                    <dt className="bp-row__sub">{t("percentCol")}</dt>
                    <dd className="m-0 tabular-nums">
                      {a.resultPercent != null ? `${Number(a.resultPercent)} %` : "–"}
                    </dd>
                  </div>
                  <div>
                    <dt className="bp-row__sub">{t("dateCol")}</dt>
                    <dd className="m-0">
                      {a.date ? format.dateTime(new Date(a.date), { dateStyle: "medium" }) : "–"}
                    </dd>
                  </div>
                  {!passFail && (
                    <div>
                      <dt className="bp-row__sub">{t("gradeCol")}</dt>
                      <dd className="m-0 tabular-nums">
                        {a.resultPercent != null
                          ? formatGrade(
                              goalResult?.attempt === a.attempt ? goalResult.grade : null,
                              gradingSystem
                            )
                          : "–"}
                      </dd>
                    </div>
                  )}
                  <div>
                    <dt className="bp-row__sub">{t("passedCol")}</dt>
                    <dd className="m-0">
                      {a.passed == null ? t("passUnknown") : a.passed ? t("passYes") : t("passNo")}
                    </dd>
                  </div>
                </dl>
              </li>
            )
          })}
        </ul>
      )}

      <FormDialog
        key={editing?.id ?? "new"}
        title={editing ? t("editAttempt") : t("addAttempt")}
        open={open}
        onOpenChange={setOpen}
        onSubmit={async (form) => {
          const payload = {
            resultPercent:
              form.get("resultPercent") && String(form.get("resultPercent")).trim() !== ""
                ? Number(form.get("resultPercent"))
                : null,
            date: String(form.get("date") || "") || null,
            passed,
            note: String(form.get("note") || "") || null,
          }
          if (editing) await updateAttempt(editing.id, payload)
          else await addAttempt(goalId, payload)
          router.refresh()
        }}
      >
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label htmlFor="at-percent">{t("percentField")}</Label>
            <Input
              id="at-percent"
              name="resultPercent"
              type="number"
              step="0.1"
              min={0}
              max={100}
              defaultValue={
                editing?.resultPercent != null ? String(Number(editing.resultPercent)) : ""
              }
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="at-date">{t("dateField")}</Label>
            <Input id="at-date" name="date" type="date" defaultValue={editing?.date ?? ""} />
          </div>
        </div>
        <label className="flex items-center gap-2 text-sm">
          <Switch checked={passed} onCheckedChange={setPassed} />
          {t("passedField")}
        </label>
        <div className="space-y-1.5">
          <Label htmlFor="at-note">{t("noteField")}</Label>
          <Input id="at-note" name="note" defaultValue={editing?.note ?? ""} />
        </div>
      </FormDialog>
    </div>
  )
}
