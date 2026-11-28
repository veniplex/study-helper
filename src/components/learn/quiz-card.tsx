"use client"

import * as React from "react"
import { HelpCircle, Play } from "lucide-react"
import { useTranslations } from "next-intl"
import { Link, useRouter } from "@/i18n/navigation"
import { deleteQuiz } from "@/app/[locale]/(app)/quiz-actions"
import { AiBadge } from "@/components/ai/ai-badge"
import { Badge } from "@/components/bento"
import { EditQuizDialog } from "@/components/learn/quiz-dialogs"
import { RowActions } from "@/components/learn/row-actions"
import { ConfirmDeleteDialog } from "@/components/studies/confirm-delete-dialog"
import { buttonVariants } from "@/components/ui/button"
import { cn } from "@/lib/utils"

export type QuizCardData = {
  id: string
  title: string
  description: string | null
  aiGenerated: boolean
  questionCount: number
  finishedCount: number
  bestScore: number
}

/** One quiz as a tile: title, size, best score, one start button, named edit and delete. */
export function QuizCard({ quiz, basePath }: { quiz: QuizCardData; basePath: string }) {
  const t = useTranslations("learn.quizzes")
  const tDecks = useTranslations("learn.decks")
  const router = useRouter()
  const [editOpen, setEditOpen] = React.useState(false)
  const [deleteOpen, setDeleteOpen] = React.useState(false)

  return (
    <>
      <article className="bp-itemcard">
        <div className="bp-itemcard__head">
          <span className="bp-itemcard__glyph" aria-hidden="true">
            <HelpCircle className="size-5" />
          </span>
          <Link href={`${basePath}/quizzes/${quiz.id}`} className="bp-itemcard__title">
            {quiz.title}
          </Link>
          <RowActions
            editLabel={tDecks("editNamed", { name: quiz.title })}
            deleteLabel={tDecks("deleteNamed", { name: quiz.title })}
            onEdit={() => setEditOpen(true)}
            onDelete={() => setDeleteOpen(true)}
          />
        </div>
        {quiz.description && (
          <p className="bp-text-sm m-0 line-clamp-2 text-muted-foreground">{quiz.description}</p>
        )}
        <div className="bp-itemcard__meta">
          <span>{t("questions", { count: quiz.questionCount })}</span>
          {quiz.finishedCount > 0 && <Badge variant="soft">{t("bestScore", { score: quiz.bestScore })}</Badge>}
          {quiz.aiGenerated && <AiBadge iconOnly />}
        </div>
        {quiz.questionCount === 0 ? (
          <span className={cn(buttonVariants({ size: "sm" }), "w-full opacity-45")} aria-disabled="true">
            <Play className="size-4" aria-hidden="true" />
            {t("start")}
          </span>
        ) : (
          <Link
            href={`${basePath}/quizzes/${quiz.id}?run=1`}
            className={cn(buttonVariants({ size: "sm" }), "w-full no-underline")}
          >
            <Play className="size-4" aria-hidden="true" />
            {t("start")}
          </Link>
        )}
      </article>
      <EditQuizDialog
        quizId={quiz.id}
        initialTitle={quiz.title}
        initialDescription={quiz.description}
        open={editOpen}
        onOpenChange={setEditOpen}
      />
      <ConfirmDeleteDialog
        open={deleteOpen}
        onOpenChange={setDeleteOpen}
        label={quiz.title}
        consequence={t("deleteConsequence")}
        onConfirm={async () => {
          await deleteQuiz(quiz.id)
          router.refresh()
        }}
      />
    </>
  )
}
