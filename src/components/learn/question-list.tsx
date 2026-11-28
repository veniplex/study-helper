"use client"

import * as React from "react"
import { Loader2 } from "lucide-react"
import { useTranslations } from "next-intl"
import { useRouter } from "@/i18n/navigation"
import { useActionErrorToast } from "@/components/action-error-toast"
import { deleteQuestion, updateQuestion } from "@/app/[locale]/(app)/quiz-actions"
import { Badge, TextField, Toggle } from "@/components/bento"
import { RowActions } from "@/components/learn/row-actions"
import { ConfirmDeleteDialog } from "@/components/studies/confirm-delete-dialog"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog"

export type QuestionItem = {
  id: string
  kind: "multiple_choice" | "free_text"
  prompt: string
  options: string[] | null
  correctIndex: number | null
  referenceAnswer: string | null
  explanation: string | null
}

function EditQuestionDialog({
  question,
  open,
  onOpenChange,
}: {
  question: QuestionItem
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const t = useTranslations("learn.questionForm")
  const tCommon = useTranslations("common")
  const router = useRouter()
  const showError = useActionErrorToast()
  const [pending, setPending] = React.useState(false)
  const [options, setOptions] = React.useState<string[]>(question.options ?? ["", "", "", ""])
  const [correctIndex, setCorrectIndex] = React.useState(question.correctIndex ?? 0)

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const form = new FormData(e.currentTarget)
    const payload =
      question.kind === "multiple_choice"
        ? {
            kind: "multiple_choice" as const,
            prompt: String(form.get("prompt")),
            options: options.filter((o) => o.trim()),
            correctIndex,
            explanation: String(form.get("explanation") || "") || null,
          }
        : {
            kind: "free_text" as const,
            prompt: String(form.get("prompt")),
            referenceAnswer: String(form.get("referenceAnswer")),
            explanation: String(form.get("explanation") || "") || null,
          }
    setPending(true)
    try {
      await updateQuestion(question.id, payload)
      onOpenChange(false)
      router.refresh()
    } catch (error) {
      showError(error)
    } finally {
      setPending(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{t("editTitle")}</DialogTitle>
        </DialogHeader>
        <form onSubmit={onSubmit} className="flex flex-col gap-4">
          <TextField multiline rows={2} name="prompt" label={t("prompt")} defaultValue={question.prompt} required />
          {question.kind === "multiple_choice" ? (
            <fieldset className="m-0 flex flex-col gap-2 border-0 p-0">
              <legend className="bp-field__label mb-1">{t("options")}</legend>
              {options.map((opt, i) => (
                <div key={i} className="flex items-center gap-2">
                  <Toggle
                    kind="radio"
                    name="eq-correct"
                    checked={correctIndex === i}
                    onChange={() => setCorrectIndex(i)}
                    label={<span className="sr-only">{t("correct")}</span>}
                    className="shrink-0"
                  />
                  <TextField
                    label={t("option", { n: i + 1 })}
                    fieldClassName="flex-1"
                    value={opt}
                    onChange={(e) => setOptions((prev) => prev.map((o, j) => (j === i ? e.target.value : o)))}
                  />
                </div>
              ))}
            </fieldset>
          ) : (
            <TextField
              multiline
              rows={2}
              name="referenceAnswer"
              label={t("referenceAnswer")}
              defaultValue={question.referenceAnswer ?? ""}
              required
            />
          )}
          <TextField
            multiline
            rows={2}
            name="explanation"
            label={t("explanation")}
            defaultValue={question.explanation ?? ""}
          />
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              {tCommon("cancel")}
            </Button>
            <Button type="submit" disabled={pending}>
              {pending && <Loader2 className="size-4 animate-spin" aria-hidden="true" />}
              {tCommon("save")}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  )
}

export function QuestionList({ questions }: { questions: QuestionItem[] }) {
  const tForm = useTranslations("learn.questionForm")
  const tDecks = useTranslations("learn.decks")
  const tQuiz = useTranslations("learn.quizzes")
  const router = useRouter()
  const [editing, setEditing] = React.useState<string | null>(null)
  const [deleting, setDeleting] = React.useState<QuestionItem | null>(null)

  if (questions.length === 0) return null

  return (
    <ul className="m-0 flex list-none flex-col gap-2 p-0">
      {questions.map((q, i) => {
        const name = q.prompt.replace(/\s+/g, " ").slice(0, 40)
        return (
          <li key={q.id} className="bp-qrow">
            <span className="bp-qrow__index" aria-hidden="true">
              {i + 1}
            </span>
            <span className="bp-qrow__prompt">{q.prompt}</span>
            <Badge variant="soft">{q.kind === "multiple_choice" ? tForm("mc") : tForm("freeText")}</Badge>
            <RowActions
              editLabel={tDecks("editNamed", { name })}
              deleteLabel={tDecks("deleteNamed", { name })}
              onEdit={() => setEditing(q.id)}
              onDelete={() => setDeleting(q)}
            />
            <EditQuestionDialog
              question={q}
              open={editing === q.id}
              onOpenChange={(v) => setEditing(v ? q.id : null)}
            />
          </li>
        )
      })}
      <ConfirmDeleteDialog
        open={deleting !== null}
        onOpenChange={(o) => !o && setDeleting(null)}
        label={deleting?.prompt.replace(/\s+/g, " ").slice(0, 40) ?? ""}
        consequence={tQuiz("deleteQuestionConsequence")}
        onConfirm={async () => {
          if (deleting) {
            await deleteQuestion(deleting.id)
            router.refresh()
          }
        }}
      />
    </ul>
  )
}
