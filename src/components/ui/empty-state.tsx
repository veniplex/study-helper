import type { LucideIcon } from "lucide-react"
import { cn } from "@/lib/utils"

/**
 * Bento Pop EmptyState: three dots (or an icon), a title, what will appear here and
 * how to get it, and one action that fixes the emptiness. No illustrations.
 */
export function EmptyState({
  icon: Icon,
  title,
  description,
  action,
  className,
}: {
  icon?: LucideIcon
  title: string
  description?: string
  action?: React.ReactNode
  className?: string
}) {
  return (
    <div className={cn("bp-empty", className)}>
      {Icon ? (
        <span className="flex size-12 items-center justify-center rounded-full bg-tile-lilac text-on-tile">
          <Icon className="size-6" aria-hidden="true" />
        </span>
      ) : (
        <div className="bp-dots" aria-hidden="true">
          <span />
          <span />
          <span />
        </div>
      )}
      <h2 className="bp-empty__title">{title}</h2>
      {description && <p className="bp-empty__text">{description}</p>}
      {action && <div className="mt-2">{action}</div>}
    </div>
  )
}
