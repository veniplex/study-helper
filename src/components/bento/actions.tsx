import * as React from "react"

import { cn } from "@/lib/utils"

/* IconButton -------------------------------------------------------------- */

export type IconButtonTone = "surface" | "tonal" | "inverse"

type IconButtonProps = Omit<React.ComponentProps<"button">, "aria-label"> & {
  /** Accessible name. Required: an icon-only button has no text. */
  label: string
  tone?: IconButtonTone
  /** Render another element (for example a Link) instead of a button. */
  as?: React.ElementType
  href?: string
}

const iconTone: Record<IconButtonTone, string | undefined> = {
  surface: undefined,
  tonal: "bp-iconbtn--tonal",
  inverse: "bp-iconbtn--inverse",
}

/** Round 44px button holding one icon. Pass a 20px stroke icon that uses currentColor. */
export function IconButton({
  label,
  tone = "surface",
  as,
  className,
  children,
  ...props
}: IconButtonProps) {
  const Comp: React.ElementType = as ?? (props.href ? "a" : "button")
  const extra = Comp === "button" ? { type: props.type ?? "button" } : {}
  return (
    <Comp {...extra} aria-label={label} className={cn("bp-iconbtn", iconTone[tone], className)} {...props}>
      {children}
    </Comp>
  )
}

/* Chip -------------------------------------------------------------------- */

type ChipProps = Omit<React.ComponentProps<"button">, "aria-pressed"> & {
  /** Selected state; drives aria-pressed, which is the styling hook. */
  pressed: boolean
}

/** Selectable pill for filters and quick choices. You own the state. */
export function Chip({ pressed, className, type = "button", ...props }: ChipProps) {
  return <button type={type} aria-pressed={pressed} className={cn("bp-chip", className)} {...props} />
}

/** Flex row for related chips, space-2 gap. */
export function ChipRow({ className, ...props }: React.ComponentProps<"div">) {
  return <div className={cn("flex flex-wrap gap-[var(--space-2)]", className)} {...props} />
}

/* ConfidencePicker ---------------------------------------------------------- */

export type Confidence = "guessing" | "unsure" | "sure"

const defaultConfidenceLabels: Record<Confidence, string> = {
  guessing: "Guessing",
  unsure: "Unsure",
  sure: "Sure",
}

type ConfidencePickerProps = {
  value: Confidence | null
  onChange: (value: Confidence) => void
  /** The line above the chips. */
  legend?: string
  labels?: Record<Confidence, string>
  className?: string
}

/** Asks how sure the learner is before the answer is shown. Exactly one chip is pressed. */
export function ConfidencePicker({
  value,
  onChange,
  legend = "Before you look: how sure are you?",
  labels = defaultConfidenceLabels,
  className,
}: ConfidencePickerProps) {
  const id = React.useId()
  return (
    <div role="group" aria-labelledby={id} className={cn("flex flex-col gap-[var(--space-2)]", className)}>
      <p id={id} className="bp-text-sm m-0 text-muted-foreground">
        {legend}
      </p>
      <div className="bp-choice-row">
        {(Object.keys(defaultConfidenceLabels) as Confidence[]).map((key) => (
          <Chip key={key} pressed={value === key} onClick={() => onChange(key)}>
            {labels[key]}
          </Chip>
        ))}
      </div>
    </div>
  )
}
