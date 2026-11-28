"use client"

import * as React from "react"

import { cn } from "@/lib/utils"

/* Slider -------------------------------------------------------------------- */

type SliderProps = Omit<React.ComponentProps<"input">, "type" | "className" | "value" | "defaultValue" | "onChange"> & {
  label: string
  /** Unit shown after the current value, for example "h". */
  unit?: string
  value?: number
  defaultValue?: number
  onValueChange?: (value: number) => void
}

/** Native range input tinted with accent, always with a label that shows the value. */
export function Slider({
  label,
  unit,
  min = 0,
  max = 100,
  value,
  defaultValue,
  onValueChange,
  id: idProp,
  ...props
}: SliderProps) {
  const autoId = React.useId()
  const id = idProp ?? autoId
  const [inner, setInner] = React.useState(defaultValue ?? Number(min))
  const current = value ?? inner
  const valueText = unit ? `${current} ${unit}` : String(current)
  return (
    <div className="bp-field">
      <label className="bp-field__label" htmlFor={id}>
        {label}: <span>{current}</span>
        {unit ? ` ${unit}` : ""}
      </label>
      <input
        {...props}
        id={id}
        type="range"
        className="bp-slider"
        min={min}
        max={max}
        value={current}
        aria-valuetext={valueText}
        onChange={(e) => {
          const next = Number(e.target.value)
          setInner(next)
          onValueChange?.(next)
        }}
      />
    </div>
  )
}

/* Dropzone ------------------------------------------------------------------ */

type DropzoneProps = {
  /** One sentence naming what can be dropped. */
  children: React.ReactNode
  buttonLabel: string
  onFiles: (files: File[]) => void
  accept?: string
  multiple?: boolean
  disabled?: boolean
  className?: string
}

/** Upload area. Handles drag and drop and the file input fallback; you show the files. */
export function Dropzone({
  children,
  buttonLabel,
  onFiles,
  accept,
  multiple = true,
  disabled,
  className,
}: DropzoneProps) {
  const inputRef = React.useRef<HTMLInputElement>(null)
  const [dragging, setDragging] = React.useState(false)

  function take(list: FileList | null) {
    if (!list || list.length === 0) return
    onFiles(Array.from(list))
  }

  return (
    <div
      className={cn("bp-drop", className)}
      data-dragging={dragging}
      onDragOver={(e) => {
        if (disabled) return
        e.preventDefault()
        setDragging(true)
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={(e) => {
        e.preventDefault()
        setDragging(false)
        if (!disabled) take(e.dataTransfer.files)
      }}
    >
      <span>{children}</span>
      <button
        type="button"
        className="bp-btn bp-btn--sm bp-btn--tonal"
        disabled={disabled}
        onClick={() => inputRef.current?.click()}
      >
        {buttonLabel}
      </button>
      <input
        ref={inputRef}
        type="file"
        className="sr-only"
        tabIndex={-1}
        aria-hidden="true"
        accept={accept}
        multiple={multiple}
        disabled={disabled}
        onChange={(e) => {
          take(e.target.files)
          e.target.value = ""
        }}
      />
    </div>
  )
}
