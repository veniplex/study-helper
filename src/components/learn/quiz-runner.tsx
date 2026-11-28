"use client"

import * as React from "react"
import { Loader2, X } from "lucide-react"
import { useTranslations } from "next-intl"
import {
  IconButton,
  ProgressBar,
  QuizOption,
  TextField,
  Tile,
  TileEyebrow,
  TileMeta,
  TileValue,
  TopBar,
} from "@/components/bento"
import { StateMark } from "@/components/luf"
import { Link, useRouter } from "@/i18n/navigation"
import { useActionErrorToast } from "@/components/action-error-toast"
import { Button, buttonVariants } from "@/components/ui/button"
import { submitAttempt, type AttemptResult } from "@/app/[locale]/(app)/quiz-actions"
import { cn } from "@/lib/utils"
import { LeaveConfirm } from "./session/leave-confirm"
import { clearDraft, draftKey, hasUnsavedAnswers, loadDraft, saveDraft } from "./session/quiz-draft"

export type RunnerQuestion = {
  id: string
  kind: "multiple_choice" | "free_text"
  prompt: string
  options: string[] | null
}

const LETTERS = "ABCDEFGHI"

function isTyping(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLElement &&
    (target.isContentEditable || target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT")
  )
}

/** One result row, in the fixed feedback order: verdict, your answer, what was said, the key. */
export function QuestionResult({
  index,
  result,
  rubric,
}: {
  index: number
  result: AttemptResult["results"][number]
  /** Slot for the richer rubric result of the future grading (criteria, quotes, sources). */
  rubric?: React.ReactNode
}) {
  const t = useTranslations("learn.quizzes")
  const tr = useTranslations("learn.quizzes.resultScreen")
  const verdict = result.correct ? "correct" : "wrong"
  return (
    <li className="m-0 list-none">
      <article className="bp-card gap-3 p-5" aria-labelledby={`qr-${result.questionId}`}>
        <div className="flex flex-wrap items-center gap-2">
          <span className="bp-text-sm text-muted-foreground">{tr("questionN", { n: index + 1 })}</span>
          {result.graded ? (
            <StateMark verdict={verdict} />
          ) : (
            <span className="luf-state" data-verdict="partly">
              {t("notScored")}
            </span>
          )}
        </div>
        <h3 id={`qr-${result.questionId}`} className="bp-title-md m-0">
          {result.prompt}
        </h3>
        <div className="luf-feedback" role="group">
          <p>
            <strong>{t("yourAnswer")}:</strong> {result.answerText || tr("noAnswer")}
          </p>
          {result.feedback && <p className="luf-feedback__text">{result.feedback}</p>}
          {!result.graded && <p className="luf-feedback__again">{t("notGraded")}</p>}
          {(!result.correct || !result.graded) && result.correctAnswer && (
            <div className="luf-solution">
              <strong>{tr("rightAnswer")}</strong>
              <ul>
                <li>{result.correctAnswer}</li>
              </ul>
            </div>
          )}
          {result.explanation && (
            <p className="luf-feedback__text">
              <strong>{t("explanation")}:</strong> {result.explanation}
            </p>
          )}
          {rubric}
        </div>
      </article>
    </li>
  )
}

export function QuizRunner({
  quizId,
  questions,
  deckLinkBase,
}: {
  quizId: string
  questions: RunnerQuestion[]
  /** `/studies/{programId}/{moduleId}`: where "back" goes, and the base of the mistakes deck link. */
  deckLinkBase?: string
}) {
  const t = useTranslations("learn.quizzes")
  const tRun = useTranslations("learn.quizzes.run")
  const tr = useTranslations("learn.quizzes.resultScreen")
  const router = useRouter()
  const showError = useActionErrorToast()
  const questionIds = React.useMemo(() => questions.map((q) => q.id), [questions])
  const storageKey = React.useMemo(() => draftKey(quizId, questionIds), [quizId, questionIds])

  const [index, setIndex] = React.useState(0)
  const [answers, setAnswers] = React.useState<Record<string, string>>({})
  const [hydrated, setHydrated] = React.useState(false)
  const [grading, setGrading] = React.useState(false)
  const [result, setResult] = React.useState<AttemptResult | null>(null)
  const [leaveOpen, setLeaveOpen] = React.useState(false)
  const [startedAt] = React.useState(() => Date.now())
  const groupRef = React.useRef<HTMLDivElement>(null)
  const textRef = React.useRef<HTMLTextAreaElement>(null)

  // Restore a draft after mount (sessionStorage does not exist on the server).
  /* eslint-disable react-hooks/set-state-in-effect -- restoring from sessionStorage can only happen after mount */
  React.useEffect(() => {
    const draft = loadDraft(storageKey, questionIds)
    if (draft) {
      setAnswers(draft.answers)
      setIndex(draft.index)
    }
    setHydrated(true)
  }, [storageKey, questionIds])
  /* eslint-enable react-hooks/set-state-in-effect */

  React.useEffect(() => {
    if (!hydrated || result) return
    saveDraft(storageKey, { answers, index })
  }, [hydrated, result, storageKey, answers, index])

  const unsaved = hasUnsavedAnswers(answers) && !result
  React.useEffect(() => {
    if (!unsaved) return
    const guard = (e: BeforeUnloadEvent) => {
      e.preventDefault()
      e.returnValue = ""
    }
    window.addEventListener("beforeunload", guard)
    return () => window.removeEventListener("beforeunload", guard)
  }, [unsaved])

  const current = questions[index]
  const isLast = index === questions.length - 1
  const answer = current ? (answers[current.id] ?? "") : ""
  const answered = answer !== ""
  const unanswered = questions.filter((q) => (answers[q.id] ?? "") === "").length
  const freeTextCount = questions.filter((q) => q.kind === "free_text").length
  const backHref = deckLinkBase ? `${deckLinkBase}/quizzes/${quizId}` : "/"

  function setAnswer(value: string) {
    if (!current) return
    setAnswers((a) => ({ ...a, [current.id]: value }))
  }

  async function finish() {
    if (grading || !hasUnsavedAnswers(answers)) return
    setGrading(true)
    try {
      const res = await submitAttempt({
        quizId,
        answers: questions.map((q) => ({ questionId: q.id, answer: answers[q.id] ?? "" })),
        durationSeconds: Math.round((Date.now() - startedAt) / 1000),
      })
      clearDraft(storageKey)
      setResult(res)
      router.refresh()
    } catch (error) {
      // The answers stay in place and in the draft, so the learner can simply try again.
      showError(error)
    } finally {
      setGrading(false)
    }
  }

  function advance() {
    if (grading) return
    if (isLast) void finish()
    else setIndex((i) => i + 1)
  }

  // Focus the question's input when the question changes.
  React.useEffect(() => {
    if (!current || result) return
    if (current.kind === "multiple_choice") {
      const target = groupRef.current?.querySelector<HTMLElement>("[role=radio][tabindex='0']")
      target?.focus({ preventScroll: true })
    } else {
      textRef.current?.focus({ preventScroll: true })
    }
  }, [current?.id, result]) // eslint-disable-line react-hooks/exhaustive-deps

  // Keys: 1-9 choose, Enter continues (Ctrl/Cmd+Enter from a text answer). Typing is never hijacked.
  const keys = React.useRef({ advance, setAnswer, current, answered, leaveOpen })
  React.useEffect(() => {
    keys.current = { advance, setAnswer, current, answered, leaveOpen }
  })
  React.useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      const k = keys.current
      if (e.defaultPrevented || !k.current || k.leaveOpen || e.altKey || e.repeat) return
      if (isTyping(e.target)) {
        if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && k.answered) {
          e.preventDefault()
          k.advance()
        }
        return
      }
      if (e.ctrlKey || e.metaKey || e.shiftKey) return
      const onButton = e.target instanceof HTMLElement && !!e.target.closest("button:not([role=radio]), a[href]")
      if (e.key === "Enter" && !onButton && k.answered) {
        e.preventDefault()
        k.advance()
        return
      }
      if (k.current.kind === "multiple_choice" && k.current.options && /^[1-9]$/.test(e.key)) {
        const i = Number(e.key) - 1
        if (i < k.current.options.length) {
          e.preventDefault()
          k.setAnswer(String(i))
          groupRef.current?.querySelectorAll<HTMLElement>("[role=radio]")[i]?.focus({ preventScroll: true })
        }
      }
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [])

  function onRadioKeyDown(e: React.KeyboardEvent, i: number, count: number) {
    const move = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[e.key]
    if (move == null) return
    e.preventDefault()
    const next = (i + move + count) % count
    setAnswer(String(next))
    groupRef.current?.querySelectorAll<HTMLElement>("[role=radio]")[next]?.focus()
  }

  // ---- result ---------------------------------------------------------------------------
  if (result) {
    const gradable = result.results.filter((r) => r.graded)
    const correct = gradable.filter((r) => r.correct).length
    const hasMistakes = gradable.some((r) => !r.correct)
    const primary = cn(buttonVariants({ variant: "accent", size: "lg" }), "w-full no-underline")
    return (
      <div className="bp-session">
        <TopBar title={tr("eyebrow")} />
        <Tile tone="inverse" className="gap-2">
          <TileEyebrow>{tr("score")}</TileEyebrow>
          {result.score != null ? (
            <>
              <TileValue xl>
                {result.score}
                <span aria-hidden="true">%</span>
                <span className="sr-only"> {tr("scoreLabel")}</span>
              </TileValue>
              <TileMeta>{tr("gradedCount", { correct, total: gradable.length })}</TileMeta>
            </>
          ) : (
            <TileValue>{t("resultNotGraded")}</TileValue>
          )}
        </Tile>

        <div className="flex flex-col gap-3">
          {hasMistakes ? (
            <Link href={`${deckLinkBase ?? ""}/quizzes/${quizId}?run=1&wrong=1`} className={primary}>
              {tr("retry")}
            </Link>
          ) : (
            <Link href={deckLinkBase ?? "/"} className={primary}>
              {tr("back")}
            </Link>
          )}
          {result.mistakesAdded > 0 && (
            <p className="bp-text-md m-0 text-center">
              {t("mistakesAdded", { count: result.mistakesAdded })}
              {deckLinkBase && result.mistakesDeckId && (
                <>
                  {" "}
                  <Link href={`${deckLinkBase}/decks/${result.mistakesDeckId}`} className="text-accent-brand underline">
                    {t("openMistakesDeck")}
                  </Link>
                </>
              )}
            </p>
          )}
          {hasMistakes && deckLinkBase && (
            <div className="text-center">
              <Link href={deckLinkBase} className="bp-text-md text-accent-brand underline">
                {tr("back")}
              </Link>
            </div>
          )}
        </div>

        <section aria-label={tr("review")} className="flex flex-col gap-3">
          <h2 className="bp-title-md m-0">{tr("review")}</h2>
          <ol className="m-0 flex list-none flex-col gap-3 p-0">
            {result.results.map((r, i) => (
              <QuestionResult key={r.questionId} index={i} result={r} />
            ))}
          </ol>
        </section>
      </div>
    )
  }

  if (!current) return null
  const options = current.options ?? []
  const checkedIndex = answered ? Number(answer) : -1

  return (
    <div className="bp-session">
      <TopBar
        title={t("question", { current: index + 1, total: questions.length })}
        trailing={
          <IconButton
            label={tRun("close")}
            onClick={() => (unsaved ? setLeaveOpen(true) : router.push(backHref))}
          >
            <X className="size-5" aria-hidden="true" />
          </IconButton>
        }
      />
      <ProgressBar value={(index / questions.length) * 100} label={tRun("progressLabel")} />

      <article className="bp-card" aria-labelledby="quiz-prompt">
        <h2 id="quiz-prompt" className="bp-card__q m-0">
          {current.prompt}
        </h2>
        {current.kind === "multiple_choice" && current.options ? (
          <div
            ref={groupRef}
            role="radiogroup"
            aria-labelledby="quiz-prompt"
            className="flex flex-col gap-[var(--space-2)]"
          >
            {options.map((option, i) => {
              const checked = checkedIndex === i
              return (
                <QuizOption
                  key={i}
                  role="radio"
                  aria-checked={checked}
                  tabIndex={checked || (checkedIndex < 0 && i === 0) ? 0 : -1}
                  letter={LETTERS[i] ?? String(i + 1)}
                  state={checked ? "selected" : undefined}
                  stateLabel={checked ? tRun("selected") : undefined}
                  onClick={() => setAnswer(String(i))}
                  onKeyDown={(e) => onRadioKeyDown(e, i, options.length)}
                >
                  {option}
                </QuizOption>
              )
            })}
          </div>
        ) : (
          <TextField
            multiline
            rows={5}
            label={t("yourAnswer")}
            placeholder={t("freeTextPlaceholder")}
            hint={tRun("textHint")}
            value={answer}
            onChange={(e) => setAnswer(e.target.value)}
            ref={textRef}
          />
        )}
      </article>

      {isLast && unanswered > 0 && (
        <p className="bp-text-sm m-0 text-center text-muted-foreground" role="status">
          {tRun("unanswered", { count: unanswered })}
        </p>
      )}

      <div className="flex items-center justify-between gap-2">
        <Button
          variant="ghost"
          onClick={() => setIndex((i) => Math.max(0, i - 1))}
          disabled={index === 0 || grading}
        >
          {t("previous")}
        </Button>
        {isLast ? (
          <Button onClick={finish} disabled={!hasUnsavedAnswers(answers) || grading}>
            {grading && <Loader2 className="size-4 animate-spin" aria-hidden="true" />}
            {grading ? (freeTextCount > 0 ? t("gradingCount", { count: freeTextCount }) : t("grading")) : t("finish")}
          </Button>
        ) : (
          <Button variant={answered ? "default" : "outline"} onClick={advance}>
            {answered ? t("next") : t("skip")}
            <kbd className="bp-kbd" aria-hidden="true">
              Enter
            </kbd>
          </Button>
        )}
      </div>

      <p className="bp-session__meta m-0 hidden justify-center gap-4 md:flex" aria-label={tRun("keysHint")}>
        {current.kind === "multiple_choice" && (
          <span>
            <kbd className="bp-kbd">1</kbd>
            <kbd className="bp-kbd ml-1">{Math.min(9, options.length)}</kbd> {tRun("keyChoose")}
          </span>
        )}
        <span>
          <kbd className="bp-kbd">{current.kind === "free_text" ? "Ctrl+Enter" : "Enter"}</kbd> {tRun("keyContinue")}
        </span>
      </p>

      <LeaveConfirm
        open={leaveOpen}
        onOpenChange={setLeaveOpen}
        title={tRun("leaveTitle")}
        text={tRun("leaveText")}
        keepLabel={tRun("keep")}
        leaveLabel={tRun("leave")}
        onLeave={() => {
          clearDraft(storageKey)
          router.push(backHref)
        }}
      />
    </div>
  )
}
