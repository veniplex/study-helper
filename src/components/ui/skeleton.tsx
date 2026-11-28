import { cn } from "@/lib/utils"

// Bento Pop: a flat placeholder, no shimmer.
function Skeleton({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="skeleton"
      className={cn("rounded-md bg-border", className)}
      {...props}
    />
  )
}

export { Skeleton }
