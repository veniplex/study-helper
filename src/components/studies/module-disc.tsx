import * as React from "react"

import { getModuleIcon, moduleInitial } from "@/lib/module-visuals"
import { cn } from "@/lib/utils"

const SIZES = {
  sm: { disc: "size-8", icon: "size-4", initial: "text-[12px]" },
  md: { disc: "size-11", icon: "size-5", initial: "text-[13px]" },
  lg: { disc: "size-14", icon: "size-6", initial: "text-[14px]" },
} as const

/**
 * A course's identity: its icon on a neutral surface-2 disc, with the initial of its
 * name as a small second cue. Decorative, the course name always sits next to it.
 */
export function ModuleDisc({
  icon,
  name,
  size = "md",
  showInitial = false,
  className,
}: {
  icon: string | null | undefined
  name?: string | null
  size?: keyof typeof SIZES
  showInitial?: boolean
  className?: string
}) {
  const s = SIZES[size]
  const initial = showInitial ? moduleInitial(name) : ""
  return (
    <span
      aria-hidden="true"
      className={cn(
        "bg-surface-2 text-ink relative inline-flex shrink-0 items-center justify-center rounded-full",
        s.disc,
        className
      )}
    >
      {React.createElement(getModuleIcon(icon), { className: s.icon, strokeWidth: 2 })}
      {initial && (
        <span
          className={cn(
            "bg-inverse text-on-inverse absolute -right-1 -bottom-1 flex size-5 items-center justify-center rounded-full font-bold",
            s.initial
          )}
        >
          {initial}
        </span>
      )}
    </span>
  )
}
