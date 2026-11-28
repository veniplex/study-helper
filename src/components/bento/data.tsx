import * as React from "react"

import { cn } from "@/lib/utils"

/* ProgressBar --------------------------------------------------------------- */

type ProgressBarProps = {
  /** 0 to 100. */
  value: number
  /** Accessible name. Always show the number as text nearby. */
  label: string
  /** Use on a pastel tile. */
  onTile?: boolean
  className?: string
}

const clamp = (n: number, min = 0, max = 100) => Math.min(max, Math.max(min, n))

export function ProgressBar({ value, label, onTile, className }: ProgressBarProps) {
  const v = clamp(value)
  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuenow={Math.round(v)}
      aria-valuemin={0}
      aria-valuemax={100}
      className={cn("bp-progress", onTile && "bp-progress--tile", className)}
    >
      <div className="bp-progress__fill" style={{ width: `${v}%` }} />
    </div>
  )
}

/* ReadinessRing ------------------------------------------------------------- */

const CIRCUMFERENCE = 226.2

/** Circular readiness score for one exam (88px). */
export function ReadinessRing({
  value,
  label,
  className,
}: {
  value: number
  /** Defaults to "Readiness 64 percent". */
  label?: string
  className?: string
}) {
  const v = clamp(value)
  return (
    <svg
      role="img"
      aria-label={label ?? `Readiness ${Math.round(v)} percent`}
      width="88"
      height="88"
      viewBox="0 0 88 88"
      className={className}
    >
      <circle className="bp-ring__track" cx="44" cy="44" r="36" />
      <circle
        className="bp-ring__fill"
        cx="44"
        cy="44"
        r="36"
        strokeDasharray={`${(v * 2.262).toFixed(1)} ${CIRCUMFERENCE}`}
        transform="rotate(-90 44 44)"
      />
      <text className="bp-ring__label" x="44" y="51" textAnchor="middle">
        {Math.round(v)}%
      </text>
    </svg>
  )
}

/* StatTile ------------------------------------------------------------------ */

/** Compact number with a one-word label; place two to four in an equal-column grid. */
export function StatTile({
  value,
  label,
  className,
}: {
  value: React.ReactNode
  label: React.ReactNode
  className?: string
}) {
  return (
    <div className={cn("bp-stat", className)}>
      <div className="bp-stat__value">{value}</div>
      <div className="bp-stat__label">{label}</div>
    </div>
  )
}

/** Equal-column grid for StatTiles, space-2 gap. */
export function StatRow({
  columns = 4,
  className,
  style,
  ...props
}: React.ComponentProps<"div"> & { columns?: 2 | 3 | 4 }) {
  return (
    <div
      className={cn("grid gap-[var(--space-2)]", className)}
      style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`, ...style }}
      {...props}
    />
  )
}

/* TopicStatus --------------------------------------------------------------- */

export type TopicState = "solid" | "shaky" | "weak" | "new"

const defaultStateWords: Record<TopicState, string> = {
  solid: "solid",
  shaky: "shaky",
  weak: "weak",
  new: "new",
}

type TopicStatusProps = Omit<React.ComponentProps<"div">, "children"> & {
  state: TopicState
  children: React.ReactNode
  /** The state word; defaults to the English name. Always present for screen readers. */
  stateWord?: string
  /** Show the word on screen (muted, right-aligned) instead of only for screen readers. */
  showState?: boolean
  href?: string
  as?: React.ElementType
}

/**
 * One topic with its mastery state. The state is carried by the marker's shape (full,
 * half, ring, dashed) and by a word, never by colour alone.
 */
export function TopicStatus({
  state,
  children,
  stateWord,
  showState,
  href,
  as,
  className,
  ...props
}: TopicStatusProps) {
  const Comp: React.ElementType = as ?? (href ? "a" : "div")
  const word = stateWord ?? defaultStateWords[state]
  return (
    <Comp href={href} className={cn("bp-topic", `bp-topic--${state}`, className)} {...props}>
      <span className="bp-topic__dot" aria-hidden="true" />
      {children}
      <span className={showState ? "ml-auto text-muted-foreground" : "sr-only"}>
        {showState ? word : `, ${word}`}
      </span>
    </Comp>
  )
}

/* WeekBars ------------------------------------------------------------------ */

const defaultDays = ["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"]

type WeekBarsProps = {
  /** Study time per day, Monday first. Zero means no study. */
  values: number[]
  /** Describes the values for screen readers, for example "Study time this week: Monday 30 ...". */
  label: string
  days?: string[]
  className?: string
}

/** Seven bars of study time per day. A glanceable summary, not a chart to read values from. */
export function WeekBars({ values, label, days = defaultDays, className }: WeekBarsProps) {
  const seven = Array.from({ length: 7 }, (_, i) => values[i] ?? 0)
  const max = Math.max(...seven, 1)
  return (
    <div className={className}>
      <div className="bp-bars" role="img" aria-label={label}>
        {seven.map((v, i) =>
          v > 0 ? (
            <div key={i} className="bp-bars__bar" style={{ height: `${Math.round((v / max) * 100)}%` }} />
          ) : (
            <div key={i} className="bp-bars__bar bp-bars__bar--off" />
          )
        )}
      </div>
      <div className="bp-bars__labels" aria-hidden="true">
        {days.slice(0, 7).map((d) => (
          <span key={d}>{d}</span>
        ))}
      </div>
    </div>
  )
}

/* PhaseTimeline ------------------------------------------------------------- */

export type Phase = {
  name: string
  meta: string
  /** "done", or the current phase's progress from 0 to 1. Omit for a phase that has not started. */
  progress?: "done" | number
  /** Relative column width (phase length). Defaults to 10, 12 and 6 for three phases. */
  weight?: number
}

/** The plan phases from today back to exam day: Learn, Consolidate, Simulate. */
export function PhaseTimeline({ phases, className }: { phases: Phase[]; className?: string }) {
  const defaults = [10, 12, 6]
  const weights = phases.map((p, i) => p.weight ?? defaults[i] ?? 1)
  return (
    <div
      className={cn("bp-phases", className)}
      style={{ gridTemplateColumns: weights.map((w) => `${w}fr`).join(" ") }}
    >
      {phases.map((p) => (
        <div key={p.name} className={cn("bp-phase", p.progress === "done" && "bp-phase--done")}>
          <div className="bp-phase__bar">
            {typeof p.progress === "number" && <i style={{ width: `${clamp(p.progress * 100)}%` }} />}
          </div>
          <div className="bp-phase__name">{p.name}</div>
          <div className="bp-phase__meta">{p.meta}</div>
        </div>
      ))}
    </div>
  )
}

/* Avatar -------------------------------------------------------------------- */

/** Initials in a lilac disc. One or two letters; no photos in this version. */
export function Avatar({
  initials,
  size = "default",
  label,
  className,
}: {
  initials: string
  size?: "default" | "sm"
  /** Accessible name when the initials alone are not enough (for example the person's name). */
  label?: string
  className?: string
}) {
  return (
    <span
      className={cn("bp-avatar", size === "sm" && "bp-avatar--sm", className)}
      {...(label ? { role: "img", "aria-label": label } : {})}
    >
      <span aria-hidden={label ? true : undefined}>{initials.slice(0, 2)}</span>
    </span>
  )
}

/* Skeleton ------------------------------------------------------------------ */

/** Flat placeholder while content loads; no shimmer. Pair long waits with a text line. */
export function Skeleton({
  variant = "line",
  width,
  className,
  style,
}: {
  variant?: "line" | "tile"
  /** CSS width of a text line, for example "60%". */
  width?: string
  className?: string
  style?: React.CSSProperties
}) {
  return (
    <div
      aria-hidden="true"
      className={cn("bp-skel", variant === "tile" && "bp-skel--tile", className)}
      style={{ width, ...style }}
    />
  )
}
