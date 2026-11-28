"use client"

import { Switch as SwitchPrimitive } from "@base-ui/react/switch"

import { cn } from "@/lib/utils"

// Bento Pop Toggle (switch): 52x32 track, 24px thumb, accent when on.
function Switch({
  className,
  size = "default",
  ...props
}: SwitchPrimitive.Root.Props & {
  size?: "sm" | "default"
}) {
  return (
    <SwitchPrimitive.Root
      data-slot="switch"
      data-size={size}
      className={cn(
        "peer group/switch tap-target relative inline-flex shrink-0 items-center rounded-pill border-0 transition-colors aria-invalid:outline-2 aria-invalid:outline-destructive data-[size=default]:h-8 data-[size=default]:w-13 data-[size=default]:p-1 data-[size=sm]:h-6 data-[size=sm]:w-10 data-[size=sm]:p-0.5 data-checked:bg-accent-brand data-unchecked:bg-input data-disabled:cursor-not-allowed data-disabled:opacity-55",
        className
      )}
      {...props}
    >
      <SwitchPrimitive.Thumb
        data-slot="switch-thumb"
        className="pointer-events-none block rounded-full bg-surface ring-0 transition-transform group-data-[size=default]/switch:size-6 group-data-[size=sm]/switch:size-5 group-data-[size=default]/switch:data-checked:translate-x-5 group-data-[size=sm]/switch:data-checked:translate-x-4 group-data-[size=default]/switch:data-unchecked:translate-x-0 group-data-[size=sm]/switch:data-unchecked:translate-x-0"
      />
    </SwitchPrimitive.Root>
  )
}

export { Switch }
