import { notFound, redirect } from "next/navigation"
import { and, asc, desc, eq } from "drizzle-orm"
import { db } from "@/db"
import { question, quiz, quizAttempt } from "@/db/schema"
import { requireSession } from "@/lib/auth/session"
import { QuizRunner, type RunnerQuestion } from "@/components/learn/quiz-runner"

/**
 * Running a quiz is a focused flow of its own (`config/focus-routes`): the detail page
 * keeps the course chrome, this route drops it. `?wrong=1` replays the wrong answers
 * of the latest attempt.
 */
export default async function ModuleQuizRunPage({
  params,
  searchParams,
}: {
  params: Promise<{ programId: string; moduleId: string; quizId: string }>
  searchParams: Promise<{ wrong?: string }>
}) {
  const { programId, moduleId, quizId } = await params
  const { wrong } = await searchParams
  const session = await requireSession()
  const basePath = `/studies/${programId}/${moduleId}`

  const quizRow = await db.query.quiz.findFirst({
    where: and(eq(quiz.id, quizId), eq(quiz.userId, session.user.id)),
    with: { questions: { orderBy: [asc(question.sortOrder)] } },
  })
  if (!quizRow || quizRow.moduleId !== moduleId) notFound()

  let selectedQuestions = quizRow.questions
  if (wrong) {
    const latest = await db.query.quizAttempt.findFirst({
      where: and(eq(quizAttempt.quizId, quizId), eq(quizAttempt.userId, session.user.id)),
      orderBy: [desc(quizAttempt.startedAt)],
      with: { answers: true },
    })
    const wrongIds =
      latest?.answers.filter((a) => a.correct === false).map((a) => a.questionId) ?? []
    // No wrong answers to retry: send the learner back to the quiz overview instead of
    // silently replaying the whole quiz.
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
