import * as React from "react"

import { cn } from "@/lib/utils"

/* TextField ----------------------------------------------------------------- */

type TextFieldBase = {
  /** Visible label. Every input needs one; placeholders are examples. */
  label: string
  hint?: string
  /** Says what is wrong and how to fix it. Replaces the hint and turns the field red. */
  error?: string
  fieldClassName?: string
}

type TextFieldProps = TextFieldBase &
  (
    | ({ multiline?: false } & Omit<React.ComponentProps<"input">, "className">)
    | ({ multiline: true } & Omit<React.ComponentProps<"textarea">, "className">)
  ) & { className?: string }

/** Labelled text input, single or multi-line. type="date" and type="time" work too. */
export function TextField(props: TextFieldProps) {
  const { label, hint, error, fieldClassName, className, id: idProp, multiline, ...rest } = props
  const autoId = React.useId()
  const id = idProp ?? autoId
  const message = error ?? hint
  const messageId = message ? `${id}-message` : undefined
  const shared = {
    id,
    className: cn("bp-input", className),
    "aria-invalid": error ? true : undefined,
    "aria-describedby": messageId,
  }
  return (
    <div className={cn("bp-field", error && "bp-field--error", fieldClassName)}>
      <label className="bp-field__label" htmlFor={id}>
        {label}
      </label>
      {multiline ? (
        <textarea {...shared} {...(rest as React.ComponentProps<"textarea">)} />
      ) : (
        <input {...shared} {...(rest as React.ComponentProps<"input">)} />
      )}
      {message && (
        <span id={messageId} className="bp-field__hint">
          {message}
        </span>
      )}
    </div>
  )
}

type DateTimeFieldProps = Omit<Extract<TextFieldProps, { multiline?: false }>, "type" | "multiline">

/** Native date input in the TextField look. The value is always YYYY-MM-DD. */
export function DateField(props: DateTimeFieldProps) {
  return <TextField {...props} type="date" />
}

/** Native time input in the TextField look. The value is always HH:MM. */
export function TimeField(props: DateTimeFieldProps) {
  return <TextField {...props} type="time" />
}

/* Toggle -------------------------------------------------------------------- */

export type ToggleKind = "switch" | "check" | "radio"

type ToggleProps = Omit<React.ComponentProps<"input">, "type" | "className"> & {
  kind?: ToggleKind
  label: React.ReactNode
  className?: string
}

const toggleClass: Record<ToggleKind, string> = {
  switch: "bp-switch",
  check: "bp-check",
  radio: "bp-check bp-check--radio",
}

/** Switch, checkbox or radio: a native input inside a 44px tappable label. */
export function Toggle({ kind = "switch", label, className, ...props }: ToggleProps) {
  return (
    <label className={cn("bp-option", className)}>
      <input type={kind === "radio" ? "radio" : "checkbox"} className={toggleClass[kind]} {...props} />
      {label}
    </label>
  )
}
