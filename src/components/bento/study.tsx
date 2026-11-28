import * as React from "react"
import { FileText } from "lucide-react"

import { cn } from "@/lib/utils"
import { Badge } from "@/components/ui/badge"
import { ProgressBar } from "./data"
import { Tile, type TileTone } from "./layout"

/* SourcePill ---------------------------------------------------------------- */

type SourcePillProps = React.ComponentProps<"a"> & {
  /** Use on a pastel tile (UnitFrame). */
  onTile?: boolean
  /** Render a router Link instead of a plain anchor, so the locale prefix is kept. */
  as?: React.ElementType
}

/**
 * Link from generated content back to the exact place in the learner's material:
 * "Lecture 4 · slide 12". Required on every AI-generated answer, explanation and
 * grading comment; it opens the material at that page.
 */
export function SourcePill({ onTile, as, className, children, ...props }: SourcePillProps) {
  const Comp: React.ElementType = as ?? "a"
  return (
    <Comp className={cn("bp-source", onTile && "bp-source--on-tile", className)} {...props}>
      <FileText aria-hidden="true" width={14} height={14} strokeWidth={2} />
      {children}
    </Comp>
  )
}

/* ExamTile ------------------------------------------------------------------ */

type ExamTileProps = {
  course: string
  /** Countdown, for example "12 days". */
  daysLabel: string
  /** Readiness, 0 to 100. */
  readiness: number
  /** Accessible name of the progress bar. */
  readinessLabel?: string
  /** One line, for example "Written exam · 9 Dec · on plan for 82%". */
  meta: string
  href: string
  /** The nearest exam is peach; others use mint, sky or lilac. */
  tone?: Extract<TileTone, "peach" | "mint" | "sky" | "lilac">
  /** Link component for client-side navigation. */
  linkAs?: React.ElementType
  span?: React.ComponentProps<typeof Tile>["span"]
  className?: string
}

/** An exam at a glance: course, countdown, readiness and forecast. The whole tile links to the course. */
export function ExamTile({
  course,
  daysLabel,
  readiness,
  readinessLabel = "Readiness",
  meta,
  href,
  tone = "peach",
  linkAs,
  span,
  className,
}: ExamTileProps) {
  return (
    <Tile as={linkAs ?? "a"} href={href} tone={tone} span={span} className={className}>
      <div className="flex items-center justify-between">
        <div className="bp-tile__eyebrow">{course}</div>
        <Badge variant="onTile">{daysLabel}</Badge>
      </div>
      <div className="bp-tile__value">{Math.round(readiness)}%</div>
      <ProgressBar value={readiness} label={readinessLabel} onTile />
      <div className="bp-tile__meta">{meta}</div>
    </Tile>
  )
}

/* Flashcard ----------------------------------------------------------------- */

type FlashcardProps = {
  /** Course and item type, shown as soft badges. */
  tags: string[]
  question: React.ReactNode
  /** Only after the learner commits. Omit before reveal. */
  answer?: React.ReactNode
  /** Required on every AI-generated answer; pass a SourcePill. */
  source?: React.ReactNode
  /** Optional follow-up, shown after the answer. */
  deeper?: React.ReactNode
  className?: string
  children?: React.ReactNode
}

/**
 * One recall item: question first, answer only after the learner commits. Before
 * reveal put a ConfidencePicker in children; after reveal a RatingBar.
 */
export function Flashcard({
  tags,
  question,
  answer,
  source,
  deeper,
  className,
  children,
}: FlashcardProps) {
  return (
    <article className={cn("bp-card", className)}>
      <div className="bp-card__tags">
        {tags.map((t) => (
          <Badge key={t} variant="soft">
            {t}
          </Badge>
        ))}
      </div>
      <div className="bp-card__q">{question}</div>
      {answer && <div className="bp-card__a">{answer}</div>}
      {answer && source}
      {answer && deeper && <div className="bp-card__deeper">{deeper}</div>}
      {children}
    </article>
  )
}

/* RatingBar ----------------------------------------------------------------- */

export type Rating = "again" | "hard" | "good" | "easy"

const ratingOrder: Rating[] = ["again", "hard", "good", "easy"]
const defaultRatingLabels: Record<Rating, string> = {
  again: "Again",
  hard: "Hard",
  good: "Good",
  easy: "Easy",
}

type RatingBarProps = {
  /** Next interval per rating, for example { again: "10 min", ... }. */
  intervals: Record<Rating, string>
  labels?: Record<Rating, string>
  onRate?: (rating: Rating) => void
  /** Accessible name of the group, for example "How well did you remember it?". */
  groupLabel?: string
  /** Spoken between label and interval, for example "next in". */
  intervalPrefix?: string
  /** Shows the shortcut (1 to 4) on each button; use on wide screens. */
  showKeys?: boolean
  disabled?: boolean
  className?: string
}

/** Four buttons to rate recall after the answer is shown. Order and labels never change. */
export const RatingBar = React.forwardRef<HTMLDivElement, RatingBarProps>(function RatingBar(
  {
    intervals,
    labels = defaultRatingLabels,
    onRate,
    groupLabel,
    intervalPrefix = "",
    showKeys,
    disabled,
    className,
  },
  ref
) {
  return (
    <div
      ref={ref}
      role="group"
      aria-label={groupLabel}
      tabIndex={-1}
      className={cn("bp-rating", className)}
    >
      {ratingOrder.map((r, i) => (
        <button
          key={r}
          type="button"
          disabled={disabled}
          className={`bp-rating__btn bp-rating__btn--${r}`}
          onClick={() => onRate?.(r)}
        >
          <span>{labels[r]}</span>
          {intervals[r] && (
            <small>
              <span className="sr-only">, {intervalPrefix} </span>
              {intervals[r]}
            </small>
          )}
          {showKeys && (
            <kbd className="bp-kbd bp-kbd--on-tile" aria-hidden="true">
              {i + 1}
            </kbd>
          )}
        </button>
      ))}
    </div>
  )
})

/* QuizOption ---------------------------------------------------------------- */

export type QuizState = "selected" | "correct" | "wrong"

type QuizOptionProps = Omit<React.ComponentProps<"button">, "children"> & {
  /** The option key, "A" to "D". */
  letter: string
  children: React.ReactNode
  state?: QuizState
  /** After checking: the word for the state ("Correct", "Your answer"). */
  stateLabel?: string
}

/**
 * One answer option of a multiple-choice question. Wrong answers get a dashed outline
 * as well as a colour, and every checked state carries a word.
 */
export function QuizOption({
  letter,
  children,
  state,
  stateLabel,
  className,
  type = "button",
  ...props
}: QuizOptionProps) {
  return (
    <button
      type={type}
      aria-pressed={state === "selected" && props.role !== "radio" ? true : undefined}
      className={cn("bp-quiz", state && `bp-quiz--${state}`, className)}
      {...props}
    >
      <span className="bp-quiz__key" aria-hidden="true">
        {letter}
      </span>
      {children}
      {stateLabel && <span className="bp-quiz__state">{stateLabel}</span>}
    </button>
  )
}

/* ChatBubble ---------------------------------------------------------------- */

/** Stacks the messages of the tutor chat. */
export function ChatThread({ className, ...props }: React.ComponentProps<"div">) {
  return <div className={cn("bp-chat", className)} {...props} />
}

/**
 * Message in the tutor chat. Follow each AI bubble with a SourcePill and offer
 * follow-up actions as Chips below the last bubble.
 */
export function ChatBubble({
  from,
  className,
  ...props
}: React.ComponentProps<"div"> & { from: "me" | "ai" }) {
  return <div className={cn("bp-bubble", `bp-bubble--${from}`, className)} {...props} />
}

/* UnitFrame ----------------------------------------------------------------- */

type UnitFrameProps = Omit<React.ComponentProps<"section">, "title"> & {
  /** Short label, for example "Interactive unit". */
  badge: string
  /** "Step 2 of 4". */
  step?: string
  title: React.ReactNode
  /** One or two sentences. */
  text: React.ReactNode
  /** A SourcePill (use onTile). */
  source?: React.ReactNode
  /** One block button (use the onTile variant). */
  action?: React.ReactNode
}

/**
 * Fixed shell for AI-generated interactive units. Order: head, title, text, stage (the
 * children), source, action. The AI only fills the stage, with existing parts.
 */
export function UnitFrame({
  badge,
  step,
  title,
  text,
  source,
  action,
  className,
  children,
  ...props
}: UnitFrameProps) {
  return (
    <section className={cn("bp-unit", className)} {...props}>
      <div className="bp-unit__head">
        <Badge variant="onTile">{badge}</Badge>
        {step && <span>{step}</span>}
      </div>
      <h2 className="bp-unit__title">{title}</h2>
      <div className="bp-unit__text">{text}</div>
      <div className="bp-unit__stage">{children}</div>
      {source && <div className="self-start">{source}</div>}
      {action}
    </section>
  )
}

/** A labelled meter row for the stage of a UnitFrame. */
export function Meter({
  label,
  value,
  display,
}: {
  label: string
  /** 0 to 100. */
  value: number
  /** Value text, for example "€240". */
  display: string
}) {
  return (
    <div className="bp-meter">
      <span>{label}</span>
      <ProgressBar value={value} label={label} onTile />
      <span className="bp-meter__val">{display}</span>
    </div>
  )
}
