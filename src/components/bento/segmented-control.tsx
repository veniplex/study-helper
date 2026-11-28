"use client"

import * as React from "react"

import { cn } from "@/lib/utils"

export type SegmentedItem<T extends string = string> = { value: T; label: React.ReactNode }

type SegmentedControlProps<T extends string> = {
  items: SegmentedItem<T>[]
  value: T
  onValueChange: (value: T) => void
  /** Accessible name of the tab list. */
  label: string
  className?: string
}

/**
 * Two to four views of the same screen, switched in place. Roving tabindex with
 * arrow keys, Home and End; aria-selected is the styling hook.
 */
export function SegmentedControl<T extends string>({
  items,
  value,
  onValueChange,
  label,
  className,
}: SegmentedControlProps<T>) {
  const refs = React.useRef<(HTMLButtonElement | null)[]>([])

  function onKeyDown(event: React.KeyboardEvent, index: number) {
    const last = items.length - 1
    let next = index
    if (event.key === "ArrowRight") next = index === last ? 0 : index + 1
    else if (event.key === "ArrowLeft") next = index === 0 ? last : index - 1
    else if (event.key === "Home") next = 0
    else if (event.key === "End") next = last
    else return
    event.preventDefault()
    const item = items[next]
    if (item) {
      onValueChange(item.value)
      refs.current[next]?.focus()
    }
  }

  return (
    <div role="tablist" aria-label={label} className={cn("bp-seg", className)}>
      {items.map((item, index) => {
        const selected = item.value === value
        return (
          <button
            key={item.value}
            ref={(el) => {
              refs.current[index] = el
            }}
            type="button"
            role="tab"
            aria-selected={selected}
            tabIndex={selected ? 0 : -1}
            className="bp-seg__item"
            onClick={() => onValueChange(item.value)}
            onKeyDown={(e) => onKeyDown(e, index)}
          >
            {item.label}
          </button>
        )
      })}
    </div>
  )
}
