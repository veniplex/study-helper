"use client"

import * as React from "react"

import { cn } from "@/lib/utils"

/* Slider -------------------------------------------------------------------- */

type SliderProps = Omit<
  React.ComponentProps<"input">,
  "type" | "className" | "value" | "defaultValue" | "onChange"
> & {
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
  /**
   * Receives the raw DataTransfer of a drop instead of the flat file list, so a screen can
   * read dropped folders. The drop is then not passed on to `onFiles` or to ancestors.
   */
  onDataTransfer?: (data: DataTransfer) => void
  /** Extra buttons next to the main one, for example "Choose folder". */
  actions?: React.ReactNode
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
  onDataTransfer,
  actions,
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
        if (disabled) return
        if (onDataTransfer) {
          e.stopPropagation()
          onDataTransfer(e.dataTransfer)
        } else take(e.dataTransfer.files)
      }}
    >
      <span>{children}</span>
      <div className="flex flex-wrap justify-center gap-2">
        <button
          type="button"
          className="bp-btn bp-btn--sm bp-btn--tonal"
          disabled={disabled}
          onClick={() => inputRef.current?.click()}
        >
          {buttonLabel}
        </button>
        {actions}
      </div>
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
