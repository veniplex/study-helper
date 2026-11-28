"use client"

import * as React from "react"
import { X } from "lucide-react"
import { useLocale, useTranslations } from "next-intl"
import { toast } from "sonner"
import {
  Banner,
  ConfidencePicker,
  Flashcard,
  IconButton,
  ProgressBar,
  RatingBar,
  Tile,
  TileEyebrow,
  TileMeta,
  TileValue,
  Toast,
  TopBar,
  type Confidence,
  type Rating,
} from "@/components/bento"
import { Link, useRouter } from "@/i18n/navigation"
import { Button, buttonVariants } from "@/components/ui/button"
import { logStudySession } from "@/app/[locale]/(app)/learn-actions"
import { previewIntervals, type CardSchedulingFields, type ReviewRating } from "@/lib/learning/fsrs"
import { cn } from "@/lib/utils"
import { CardText, isLong, plainText } from "./session/card-text"
import { bucketReturns, formatIntervalLabel, secondsPerCard } from "./session/intervals"
import { LeaveConfirm } from "./session/leave-confirm"
import {
  createLocalUnsyncedStore,
  newClientId,
  RatingCommitQueue,
  type PendingRating,
} from "./session/pending-ratings"
import { sendReview } from "./session/review-transport"
import { SessionSummary, type SessionNext } from "./session/session-summary"

/** A card plus its FSRS scheduling fields (for the client-side interval preview) and the names
 *  shown as tags. All optional so callers that do not need them can omit them. */
export type StudyCard = {
  id: string
  front: string
  back: string
  deckName?: string
  courseName?: string
} & Partial<CardSchedulingFields>

const RATING_WORD: Record<ReviewRating, Rating> = { 1: "again", 2: "hard", 3: "good", 4: "easy" }
const WORD_RATING: Record<Rating, ReviewRating> = { again: 1, hard: 2, good: 3, easy: 4 }
const SWIPE_THRESHOLD = 90

type LogEntry = { cardId: string; rating: ReviewRating; due: Date | null; seconds: number }
type Snapshot = { queue: StudyCard[]; log: LogEntry[]; confidence: Confidence | null }

/** True for the elements that handle their own keys: typing must never trigger a shortcut. */
function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  return (
    target.isContentEditable ||
    target.tagName === "INPUT" ||
    target.tagName === "TEXTAREA" ||
    target.tagName === "SELECT"
  )
}

function isInteractiveTarget(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && !!target.closest("button, a[href], summary, [role='button']")
}

function useOnline(): boolean {
  return React.useSyncExternalStore(
    (notify) => {
      window.addEventListener("online", notify)
      window.addEventListener("offline", notify)
      return () => {
        window.removeEventListener("online", notify)
        window.removeEventListener("offline", notify)
      }
    },
    () => navigator.onLine,
    () => true
  )
}

export function StudySession({
  backHref,
  cards,
  moduleId,
  totalDue,
  variant = "deck",
  next = { moreDue: 0, plannedHref: null },
}: {
  /** Where the session came from: the deck, or Today for the global due session. */
  backHref: string
  cards: StudyCard[]
  moduleId?: string
  /** Total due cards when the session is capped; shows a "X of Y" hint. */
  totalDue?: number
  /** "due" is the global session over every deck; "deck" studies one deck. */
  variant?: "due" | "deck"
  next?: SessionNext
}) {
  const t = useTranslations("learnSession.review")
  const tDecks = useTranslations("learn.decks")
  const locale = useLocale()
  const router = useRouter()
  const online = useOnline()

  const [queue, setQueue] = React.useState(cards)
  const [revealed, setRevealed] = React.useState(false)
  const [confidence, setConfidence] = React.useState<Confidence | null>(null)
  const [log, setLog] = React.useState<LogEntry[]>([])
  const [undoSnap, setUndoSnap] = React.useState<Snapshot | null>(null)
  const [skipped, setSkipped] = React.useState(0)
  const [queuedOffline, setQueuedOffline] = React.useState(0)
  const [exitOpen, setExitOpen] = React.useState(false)
  const [startedAt] = React.useState(() => Date.now())
  const [resultMinutes, setResultMinutes] = React.useState(1)
  const [dragX, setDragX] = React.useState(0)
  const loggedRef = React.useRef(false)
  const shownAt = React.useRef(0)
  const revealRef = React.useRef<HTMLButtonElement>(null)
  const ratingRef = React.useRef<HTMLDivElement>(null)

  // ---- rating commit queue (undo window, offline, crash safety) ------------------------
  const [ratings] = React.useState(
    () =>
      new RatingCommitQueue({
        commit: async (item) => {
          if ((await sendReview(item)) === "queued") setQueuedOffline((n) => n + 1)
        },
        store: createLocalUnsyncedStore(),
      })
  )
  const snap = React.useSyncExternalStore(ratings.subscribe, ratings.getSnapshot, ratings.getSnapshot)

  const current = queue[0]
  const counts = React.useMemo(() => {
    const c: Record<ReviewRating, number> = { 1: 0, 2: 0, 3: 0, 4: 0 }
    for (const entry of log) c[entry.rating]++
    return c
  }, [log])
  const reviewed = log.length
  const repeats = counts[1]
  const total = cards.length - skipped + repeats

  // Log the elapsed study time exactly once, whether the queue ran out or the learner left.
  const reviewedRef = React.useRef(0)
  React.useEffect(() => {
    reviewedRef.current = reviewed
  }, [reviewed])
  const logOnce = React.useCallback(() => {
    if (loggedRef.current || reviewedRef.current === 0) return
    loggedRef.current = true
    const minutes = Math.max(1, Math.round((Date.now() - startedAt) / 60000))
    setResultMinutes(minutes)
    void logStudySession({
      moduleId: moduleId ?? null,
      durationMinutes: minutes,
      kind: "cards",
    }).catch((error: unknown) => {
      console.error("[study-session] failed to log session", error)
    })
  }, [moduleId, startedAt])

  React.useEffect(() => {
    if (current || reviewed === 0) return
    logOnce()
  }, [current, reviewed, logOnce])

  // Leaving by any route flushes the rating that is still in its undo window.
  React.useEffect(() => {
    const flush = () => void ratings.flush()
    const onHide = () => {
      if (document.visibilityState === "hidden") flush()
    }
    window.addEventListener("pagehide", flush)
    document.addEventListener("visibilitychange", onHide)
    return () => {
      window.removeEventListener("pagehide", flush)
      document.removeEventListener("visibilitychange", onHide)
      flush()
      logOnce()
      ratings.dispose()
    }
  }, [ratings, logOnce])

  // Ratings a previous page could not confirm (closed tab, refresh): send them again. The
  // client id makes this safe if they did arrive after all.
  React.useEffect(() => {
    let alive = true
    void ratings.recover().then((recovered) => {
      if (!alive || recovered.length === 0) return
      const done = new Set(recovered.filter((r) => r.rating !== 1).map((r) => r.cardId))
      if (done.size > 0) {
        const inCards = cards.filter((card) => done.has(card.id)).length
        setSkipped((n) => n + inCards)
        setQueue((q) => q.filter((card) => !done.has(card.id)))
      }
      toast.success(t("recovered", { count: recovered.length }))
    })
    return () => {
      alive = false
    }
  }, [ratings, t, cards])

  // ---- the current card -----------------------------------------------------------------
  const previewDates = React.useMemo<Record<ReviewRating, Date> | null>(() => {
    if (!current || current.due == null) return null
    return previewIntervals(
      {
        due: current.due,
        stability: current.stability ?? 0,
        difficulty: current.difficulty ?? 0,
        elapsedDays: current.elapsedDays ?? 0,
        scheduledDays: current.scheduledDays ?? 0,
        learningSteps: current.learningSteps ?? 0,
        reps: current.reps ?? 0,
        lapses: current.lapses ?? 0,
        state: current.state ?? 0,
        lastReview: current.lastReview ?? null,
      },
      new Date()
    )
    // eslint-disable-next-line react-hooks/exhaustive-deps -- recomputed when the card changes
  }, [current?.id])

  const intervals = React.useMemo<Record<Rating, string>>(() => {
    const now = new Date()
    const label = (r: ReviewRating) => (previewDates ? formatIntervalLabel(now, previewDates[r], locale) : "")
    return { again: label(1), hard: label(2), good: label(3), easy: label(4) }
  }, [previewDates, locale])

  React.useEffect(() => {
    shownAt.current = Date.now()
  }, [current?.id])

  // Focus follows the flow: the primary button of each step, so a keyboard learner never
  // loses their place when the buttons swap.
  React.useEffect(() => {
    if (!current) return
    if (revealed) ratingRef.current?.focus({ preventScroll: true })
    else revealRef.current?.focus({ preventScroll: true })
  }, [current?.id, revealed]) // eslint-disable-line react-hooks/exhaustive-deps

  function reveal() {
    if (current) setRevealed(true)
  }

  const rate = React.useCallback(
    (rating: ReviewRating) => {
      const card = queue[0]
      if (!card || !revealed) return
      const item: PendingRating = {
        cardId: card.id,
        rating,
        clientId: newClientId(),
        reviewedAt: new Date().toISOString(),
        confidence,
      }
      const seconds = Math.min(120, Math.max(1, (Date.now() - shownAt.current) / 1000))
      setUndoSnap({ queue, log, confidence })
      ratings.hold(item)
      setLog((l) => [...l, { cardId: card.id, rating, due: previewDates?.[rating] ?? null, seconds }])
      // Only "again" requeues the card within this session; everything else is done for today.
      setQueue((q) => (rating === 1 ? [...q.slice(1), card] : q.slice(1)))
      setRevealed(false)
      setConfidence(null)
      setDragX(0)
    },
    [queue, revealed, confidence, log, ratings, previewDates]
  )

  const undo = React.useCallback(() => {
    const item = ratings.undo()
    if (!item || !undoSnap) return
    setQueue(undoSnap.queue)
    setLog(undoSnap.log)
    setConfidence(undoSnap.confidence)
    setRevealed(true)
    setUndoSnap(null)
  }, [ratings, undoSnap])

  async function leave() {
    await ratings.flush()
    logOnce()
    router.push(backHref)
  }
  function requestExit() {
    if (current) setExitOpen(true)
    else void leave()
  }

  // ---- keyboard -----------------------------------------------------------------------
  const keys = React.useRef({ reveal, rate, undo, requestExit, revealed, hasCurrent: !!current })
  React.useEffect(() => {
    keys.current = { reveal, rate, undo, requestExit, revealed, hasCurrent: !!current }
  })
  React.useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.defaultPrevented || isTypingTarget(e.target)) return
      const k = keys.current
      const key = e.key
      const mod = e.ctrlKey || e.metaKey
      // Undo is the only shortcut that takes Ctrl/Cmd; everything else needs a bare key.
      if ((key === "z" || key === "Z") && !e.altKey && !(mod && e.shiftKey)) {
        if (e.repeat) return
        e.preventDefault()
        k.undo()
        return
      }
      if (mod || e.altKey || e.shiftKey) return
      if (key === "Escape") {
        if (!k.hasCurrent || document.querySelector("[role='dialog']")) return
        e.preventDefault()
        k.requestExit()
        return
      }
      if (e.repeat) return
      if ((key === " " || key === "Enter") && !isInteractiveTarget(e.target)) {
        if (k.hasCurrent && !k.revealed) {
          e.preventDefault()
          k.reveal()
        }
        return
      }
      if (key >= "1" && key <= "4" && k.revealed && k.hasCurrent) {
        e.preventDefault()
        k.rate(Number(key) as ReviewRating)
      }
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [])

  // ---- swipe (touch and pen) ------------------------------------------------------------
  const drag = React.useRef<{ x: number; y: number; id: number; active: boolean } | null>(null)
  function onPointerDown(e: React.PointerEvent<HTMLDivElement>) {
    if (!revealed || e.pointerType === "mouse") return
    drag.current = { x: e.clientX, y: e.clientY, id: e.pointerId, active: false }
  }
  function onPointerMove(e: React.PointerEvent<HTMLDivElement>) {
    const d = drag.current
    if (!d || d.id !== e.pointerId) return
    const dx = e.clientX - d.x
    const dy = e.clientY - d.y
    if (!d.active) {
      // Only a mostly horizontal drag starts a swipe, so long cards still scroll vertically.
      if (Math.abs(dx) > 12 && Math.abs(dx) > Math.abs(dy) * 1.5) {
        d.active = true
        try {
          e.currentTarget.setPointerCapture(e.pointerId)
        } catch {
          // not capturable (synthetic or already released): the drag still works while over the card
        }
      } else return
    }
    setDragX(dx)
  }
  function endDrag(e: React.PointerEvent<HTMLDivElement>, commit: boolean) {
    const d = drag.current
    if (!d || d.id !== e.pointerId) return
    drag.current = null
    if (!d.active) return
    const dx = e.clientX - d.x
    setDragX(0)
    if (commit && Math.abs(dx) >= SWIPE_THRESHOLD) rate(dx > 0 ? 3 : 1)
  }

  // ---- derived view state ---------------------------------------------------------------
  const pendingWord = snap.pending ? RATING_WORD[snap.pending.rating] : null
  const toast_ = pendingWord ? (
    <Toast actionLabel={t("undo")} onAction={undo}>
      {t("rated", { rating: tDecks(pendingWord) })}
    </Toast>
  ) : null

  const banners = (
    <>
      {(!online || queuedOffline > 0) && (
        <Banner tone="info" title={online ? t("offline.savedTitle") : t("offline.title")}>
          {queuedOffline > 0 ? t("offline.queued", { count: queuedOffline }) : t("offline.text")}
        </Banner>
      )}
      {snap.failed.length > 0 && (
        <Banner
          tone="danger"
          title={t("failed.title")}
          action={
            <span className="flex gap-2">
              <Button size="sm" variant="outline" onClick={() => void ratings.retryFailed()}>
                {t("failed.retry")}
              </Button>
              <Button size="sm" variant="ghost" onClick={() => ratings.discardFailed()}>
                {t("failed.discard")}
              </Button>
            </span>
          }
        >
          {t("failed.text", { count: snap.failed.length })}
        </Banner>
      )}
    </>
  )

  if (!current && reviewed === 0) {
    const planned = next.plannedHref
    return (
      <div className="bp-session">
        <TopBar title={t("empty.title")} />
        <Tile tone="mint" className="gap-3">
          <TileEyebrow>{t("empty.eyebrow")}</TileEyebrow>
          <TileValue xl>{t("empty.title")}</TileValue>
          <TileMeta>{t("empty.text")}</TileMeta>
          <div>
            <Link
              href={planned ?? (variant === "deck" ? backHref : "/")}
              className={cn(buttonVariants({ variant: "outline" }), "no-underline")}
            >
              {planned ? t("empty.next") : variant === "deck" ? t("empty.deck") : t("empty.today")}
            </Link>
          </div>
        </Tile>
        {banners}
      </div>
    )
  }

  if (!current) {
    const lastPerCard = new Map<string, LogEntry>()
    for (const entry of log) lastPerCard.set(entry.cardId, entry)
    const dues = [...lastPerCard.values()].flatMap((e) => (e.due ? [e.due] : []))
    const sameRoute = variant === "due"
    return (
      <SessionSummary
        counts={counts}
        reviewed={reviewed}
        minutes={resultMinutes}
        returns={bucketReturns(dues, new Date())}
        next={next}
        originHref={variant === "deck" ? backHref : null}
        moduleId={moduleId}
        onContinue={
          sameRoute
            ? async () => {
                await ratings.flush()
                router.refresh()
              }
            : undefined
        }
      >
        {banners}
        {toast_}
      </SessionSummary>
    )
  }

  const remainingMinutes = Math.ceil(
    (queue.length * secondsPerCard(log.map((l) => l.seconds))) / 60
  )
  const tags = [current.courseName, current.deckName].filter((x): x is string => !!x)
  const armed = Math.abs(dragX) >= SWIPE_THRESHOLD
  const hintOpacity = Math.min(1, Math.abs(dragX) / SWIPE_THRESHOLD)

  return (
    <div className="bp-session">
      <TopBar
        eyebrow={tags.at(-1)}
        title={variant === "due" ? t("titleDue") : t("title")}
        trailing={
          <IconButton label={t("close")} onClick={requestExit} aria-keyshortcuts="Escape">
            <X className="size-5" aria-hidden="true" />
          </IconButton>
        }
      />

      <div className="flex flex-col gap-2">
        <ProgressBar value={(reviewed / total) * 100} label={t("progressLabel")} />
        <div className="bp-session__meta">
          <span>{t("progress", { current: Math.min(reviewed + 1, total), total })}</span>
          <span>
            {repeats > 0 && <>{t("repeat", { count: repeats })} · </>}
            {remainingMinutes <= 1 ? t("timeLeftShort") : t("timeLeft", { minutes: remainingMinutes })}
          </span>
        </div>
        {totalDue != null && totalDue > cards.length && (
          <p className="bp-session__meta m-0">
            {t("capped", { shown: cards.length, total: totalDue })}
          </p>
        )}
      </div>

      {banners}

      <div
        className="bp-swipe"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={(e) => endDrag(e, true)}
        onPointerCancel={(e) => endDrag(e, false)}
      >
        {dragX !== 0 && (
          <span
            aria-hidden="true"
            className={cn("bp-swipe__hint", dragX > 0 ? "bp-swipe__hint--left" : "bp-swipe__hint--right")}
            data-armed={armed}
            style={{ opacity: hintOpacity }}
          >
            {tDecks(dragX > 0 ? "good" : "again")}
          </span>
        )}
        <div
          key={current.id}
          className="bp-swipe__card"
          data-dragging={dragX !== 0}
          style={{ "--dx": `${dragX}px`, "--dr": `${dragX / 40}deg` } as React.CSSProperties}
        >
          <Flashcard
            tags={tags}
            question={
              <div data-long={isLong(current.front)} className="contents">
                <CardText>{current.front}</CardText>
              </div>
            }
            answer={
              revealed ? (
                <>
                  <h2 className="sr-only">{t("answer")}</h2>
                  <CardText>{current.back}</CardText>
                </>
              ) : undefined
            }
          >
            {!revealed ? (
              <>
                <ConfidencePicker
                  value={confidence}
                  onChange={(c) => setConfidence((prev) => (prev === c ? null : c))}
                  legend={t("confidenceLegend")}
                  labels={{
                    guessing: t("confidence.guessing"),
                    unsure: t("confidence.unsure"),
                    sure: t("confidence.sure"),
                  }}
                />
                <Button ref={revealRef} className="w-full" onClick={reveal}>
                  {t("showAnswer")}
                  <kbd className="bp-kbd" aria-hidden="true">
                    Space
                  </kbd>
                </Button>
              </>
            ) : (
              <RatingBar
                ref={ratingRef}
                groupLabel={t("ratingGroup")}
                intervalPrefix={t("ratingIn")}
                intervals={intervals}
                labels={{
                  again: tDecks("again"),
                  hard: tDecks("hard"),
                  good: tDecks("good"),
                  easy: tDecks("easy"),
                }}
                showKeys
                onRate={(word) => rate(WORD_RATING[word])}
              />
            )}
          </Flashcard>
        </div>
      </div>

      {/* The answer is announced when it appears; the visible copy is the card itself. */}
      <div className="sr-only" aria-live="polite" aria-atomic="true">
        {revealed ? `${t("answerRevealed")}: ${plainText(current.back)}` : ""}
      </div>

      <div className="flex min-h-[54px] items-center justify-center">{toast_}</div>

      {revealed && (
        <p className="bp-session__meta m-0 justify-center md:hidden">{t("swipeHint")}</p>
      )}
      <p className="bp-session__meta m-0 hidden justify-center gap-4 md:flex" aria-label={t("keyHints")}>
        <span>
          <kbd className="bp-kbd">Space</kbd> {t("keyReveal")}
        </span>
        <span>
          <kbd className="bp-kbd">1</kbd>
          <kbd className="bp-kbd ml-1">4</kbd> {t("keyRate")}
        </span>
        <span>
          <kbd className="bp-kbd">Z</kbd> {t("keyUndo")}
        </span>
        <span>
          <kbd className="bp-kbd">Esc</kbd> {t("keyExit")}
        </span>
      </p>

      <LeaveConfirm
        open={exitOpen}
        onOpenChange={setExitOpen}
        title={t("exit.title")}
        text={t("exit.text", { count: queue.length })}
        keepLabel={t("exit.keep")}
        leaveLabel={t("exit.leave")}
        onLeave={leave}
      />
    </div>
  )
}
