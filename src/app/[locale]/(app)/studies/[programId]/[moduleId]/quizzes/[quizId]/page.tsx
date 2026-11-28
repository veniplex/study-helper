import { notFound, redirect } from "next/navigation"
import { and, asc, desc, eq } from "drizzle-orm"
import { getFormatter, getTranslations } from "next-intl/server"
import { db } from "@/db"
import { question, quiz, quizAttempt } from "@/db/schema"
import { requireSession } from "@/lib/auth/session"
import { Link } from "@/i18n/navigation"
import { QuestionForm } from "@/components/learn/question-form"
import { QuestionList } from "@/components/learn/question-list"
import { QuizRunner, type RunnerQuestion } from "@/components/learn/quiz-runner"
import { List, Row } from "@/components/bento"
import { buttonVariants } from "@/components/ui/button"
import { cn } from "@/lib/utils"

export default async function ModuleQuizDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ programId: string; moduleId: string; quizId: string }>
  searchParams: Promise<{ run?: string; wrong?: string }>
}) {
  const { programId, moduleId, quizId } = await params
  const { run, wrong } = await searchParams
  const session = await requireSession()
  const t = await getTranslations("learn.quizzes")
  const format = await getFormatter()
  const basePath = `/studies/${programId}/${moduleId}`

  const quizRow = await db.query.quiz.findFirst({
    where: and(eq(quiz.id, quizId), eq(quiz.userId, session.user.id)),
    with: { questions: { orderBy: [asc(question.sortOrder)] } },
  })
  if (!quizRow || quizRow.moduleId !== moduleId) notFound()

  if (run) {
    let selectedQuestions = quizRow.questions
    if (wrong) {
      const latest = await db.query.quizAttempt.findFirst({
        where: and(eq(quizAttempt.quizId, quizId), eq(quizAttempt.userId, session.user.id)),
        orderBy: [desc(quizAttempt.startedAt)],
        with: { answers: true },
      })
      const wrongIds =
        latest?.answers.filter((a) => a.correct === false).map((a) => a.questionId) ?? []
      // No wrong answers to retry → don't silently fall back to the full quiz
      // (E11); send the user back to the quiz overview.
      if (wrongIds.length === 0) redirect(`${basePath}/quizzes/${quizId}`)
      selectedQuestions = quizRow.questions.filter((q) => wrongIds.includes(q.id))
    }
    const runnerQuestions: RunnerQuestion[] = selectedQuestions.map((q) => ({
      id: q.id,
      kind: q.kind,
      prompt: q.prompt,
      options: q.options,
    }))
    return <QuizRunner quizId={quizId} questions={runnerQuestions} deckLinkBase={basePath} />
  }

  const attempts = await db.query.quizAttempt.findMany({
    where: and(eq(quizAttempt.quizId, quizId), eq(quizAttempt.userId, session.user.id)),
    orderBy: [desc(quizAttempt.startedAt)],
    limit: 20,
    with: { answers: { columns: { correct: true } } },
  })
  const finished = attempts.filter((a) => a.finishedAt)
  // Only offer "retry wrong" when the latest finished attempt actually has
  // wrong answers (E11) — otherwise retry would just replay the whole quiz.
  const hasWrong = finished[0]?.answers.some((a) => a.correct === false) ?? false

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-1">
        <h2 className="bp-title-md m-0">{quizRow.title}</h2>
        <p className="bp-text-sm m-0 text-muted-foreground">
          {t("questions", { count: quizRow.questions.length })}
        </p>
      </div>
      {quizRow.questions.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          <Link
            href={`${basePath}/quizzes/${quizId}?run=1`}
            className={cn(buttonVariants({ variant: "accent" }), "no-underline")}
          >
            {t("start")}
          </Link>
          {hasWrong && (
            <Link
              href={`${basePath}/quizzes/${quizId}?run=1&wrong=1`}
              className={cn(buttonVariants({ variant: "outline" }), "no-underline")}
            >
              {t("retryWrong")}
            </Link>
          )}
        </div>
      )}

      <QuestionList
        questions={quizRow.questions.map((q) => ({
          id: q.id,
          kind: q.kind,
          prompt: q.prompt,
          options: q.options,
          correctIndex: q.correctIndex,
          referenceAnswer: q.referenceAnswer,
          explanation: q.explanation,
        }))}
      />

      <QuestionForm quizId={quizId} />

      {finished.length > 0 && (
        <section className="flex flex-col gap-2" aria-label={t("history")}>
          <h3 className="bp-title-md m-0">{t("history")}</h3>
          <List>
            {finished.map((a) => (
              <Row
                key={a.id}
                title={a.score != null ? `${Number(a.score)}%` : t("notScored")}
                sub={format.dateTime(a.startedAt, { dateStyle: "medium", timeStyle: "short" })}
              />
            ))}
          </List>
        </section>
      )}
    </div>
  )
}
