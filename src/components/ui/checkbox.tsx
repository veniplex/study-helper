"use client"

import { Checkbox as CheckboxPrimitive } from "@base-ui/react/checkbox"

import { cn } from "@/lib/utils"
import { CheckIcon } from "lucide-react"

// Bento Pop Toggle (check): 24px, radius-sm, 2px border-strong, accent when checked.
function Checkbox({ className, ...props }: CheckboxPrimitive.Root.Props) {
  return (
    <CheckboxPrimitive.Root
      data-slot="checkbox"
      className={cn(
        "peer tap-target relative flex size-6 shrink-0 items-center justify-center rounded-sm border-2 border-input bg-surface transition-colors group-has-disabled/field:opacity-50 disabled:cursor-not-allowed disabled:opacity-55 aria-invalid:border-destructive data-checked:border-accent-brand data-checked:bg-accent-brand data-checked:text-on-accent",
        className
      )}
      {...props}
    >
      <CheckboxPrimitive.Indicator
        data-slot="checkbox-indicator"
        className="grid place-content-center text-current transition-none [&>svg]:size-4 [&>svg]:stroke-[3]"
      >
        <CheckIcon />
      </CheckboxPrimitive.Indicator>
    </CheckboxPrimitive.Root>
  )
}

export { Checkbox }
