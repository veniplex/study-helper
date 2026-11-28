import * as React from "react"
import { Input as InputPrimitive } from "@base-ui/react/input"

import { cn } from "@/lib/utils"

// Bento Pop TextField: 54px, radius-md, 2px border-strong. Date and time types use
// the same box; the picker icon is themed through color-scheme.
function Input({ className, type, ...props }: React.ComponentProps<"input">) {
  return (
    <InputPrimitive
      type={type}
      data-slot="input"
      className={cn(
        "h-13.5 w-full min-w-0 rounded-md border-2 border-input bg-surface px-4.5 text-base text-foreground transition-colors file:mr-3 file:inline-flex file:h-8 file:rounded-pill file:border-0 file:bg-secondary file:px-3 file:text-sm file:font-bold file:text-foreground placeholder:text-muted-foreground disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-55 aria-invalid:border-destructive [&::-webkit-date-and-time-value]:text-left [&::-webkit-calendar-picker-indicator]:cursor-pointer",
        className
      )}
      {...props}
    />
  )
}

export { Input }
