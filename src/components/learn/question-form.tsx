"use client"

import * as React from "react"
import { Loader2, Plus } from "lucide-react"
import { useTranslations } from "next-intl"
import { useRouter } from "@/i18n/navigation"
import { useActionErrorToast } from "@/components/action-error-toast"
import { SegmentedControl, TextField } from "@/components/bento"
import { Button } from "@/components/ui/button"
import { addQuestion } from "@/app/[locale]/(app)/quiz-actions"

export function QuestionForm({ quizId }: { quizId: string }) {
  const t = useTranslations("learn.questionForm")
  const router = useRouter()
  const showError = useActionErrorToast()
  const [pending, setPending] = React.useState(false)
  const [kind, setKind] = React.useState<"multiple_choice" | "free_text">("multiple_choice")

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const formEl = e.currentTarget
    const form = new FormData(formEl)
    setPending(true)
    try {
      if (kind === "multiple_choice") {
        const options = [1, 2, 3, 4]
          .map((i) => String(form.get(`option${i}`) || "").trim())
          .filter(Boolean)
        await addQuestion(quizId, {
          kind,
          prompt: String(form.get("prompt")),
          options,
          correctIndex: Number(form.get("correctIndex")) - 1,
          explanation: String(form.get("explanation") || "") || null,
        })
      } else {
        await addQuestion(quizId, {
          kind,
          prompt: String(form.get("prompt")),
          referenceAnswer: String(form.get("referenceAnswer")),
          explanation: String(form.get("explanation") || "") || null,
        })
      }
      formEl.reset()
      router.refresh()
    } catch (error) {
      showError(error)
    } finally {
      setPending(false)
    }
  }

  return (
    <form onSubmit={onSubmit} className="bp-itemcard">
      <h3 className="bp-title-md m-0">{t("title")}</h3>
      <SegmentedControl
        label={t("kind")}
        value={kind}
        onValueChange={setKind}
        items={[
          { value: "multiple_choice", label: t("mc") },
          { value: "free_text", label: t("freeText") },
        ]}
      />
      <TextField multiline rows={2} name="prompt" label={t("prompt")} required />
      {kind === "multiple_choice" ? (
        <>
          <div className="grid gap-3 sm:grid-cols-2">
            {[1, 2, 3, 4].map((i) => (
              <TextField key={i} name={`option${i}`} label={t("option", { n: i })} required={i <= 2} />
            ))}
          </div>
          <TextField
            name="correctIndex"
            type="number"
            min={1}
            max={4}
            defaultValue={1}
            label={t("correctIndex")}
            fieldClassName="max-w-48"
            required
          />
        </>
      ) : (
        <TextField multiline rows={2} name="referenceAnswer" label={t("referenceAnswer")} required />
      )}
      <TextField name="explanation" label={t("explanation")} />
      <div>
        <Button type="submit" variant="outline" disabled={pending}>
          {pending ? <Loader2 className="size-4 animate-spin" aria-hidden="true" /> : <Plus className="size-4" aria-hidden="true" />}
          {t("submit")}
        </Button>
      </div>
    </form>
  )
}
