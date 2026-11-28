import * as React from "react"

import { cn } from "@/lib/utils"

/* Banner -------------------------------------------------------------------- */

export type BannerTone = "info" | "success" | "warning" | "danger"

const bannerClass: Record<BannerTone, string | undefined> = {
  info: undefined,
  success: "bp-banner--success",
  warning: "bp-banner--warning",
  danger: "bp-banner--danger",
}

type BannerProps = Omit<React.ComponentProps<"div">, "title"> & {
  tone?: BannerTone
  /** Bold short statement; the body is one sentence. Colour is never the only signal. */
  title: React.ReactNode
  /** Optional action (a small outline Button) that sits at the end of the banner. */
  action?: React.ReactNode
}

/** Inline message that explains something the app did or needs. */
export function Banner({
  tone = "info",
  title,
  action,
  children,
  className,
  ...props
}: BannerProps) {
  return (
    <div
      role={tone === "danger" ? "alert" : "status"}
      className={cn("bp-banner", bannerClass[tone], className)}
      {...props}
    >
      <span className="min-w-0 flex-1">
        <strong>{title}</strong> {children}
      </span>
      {action && <span className="shrink-0 self-center">{action}</span>}
    </div>
  )
}

/* Toast --------------------------------------------------------------------- */

type ToastProps = React.ComponentProps<"div"> & {
  actionLabel?: string
  onAction?: () => void
}

/**
 * Presentational toast (inverse pill). For live toasts use `toast()` from sonner, which
 * the app-wide Toaster styles the same way. Never use a toast for errors that need
 * action: use a Banner.
 */
export function Toast({ actionLabel, onAction, className, children, ...props }: ToastProps) {
  return (
    <div role="status" className={cn("bp-toast", className)} {...props}>
      {children}
      {actionLabel && (
        <button type="button" className="bp-toast__action" onClick={onAction}>
          {actionLabel}
        </button>
      )}
    </div>
  )
}

/* Sheet (static shell) ------------------------------------------------------- */

type SheetPanelProps = Omit<React.ComponentProps<"div">, "title"> & {
  title: React.ReactNode
  text?: React.ReactNode
}

/**
 * The visual shell of a bottom sheet: grab handle, title, text and up to two block
 * buttons as children. It has no scrim or focus trap; use `Sheet` for the modal.
 */
export function SheetPanel({ title, text, className, children, ...props }: SheetPanelProps) {
  return (
    <div className={cn("bp-sheet", className)} {...props}>
      <span className="bp-sheet__grab" aria-hidden="true" />
      <h2 className="bp-sheet__title">{title}</h2>
      {text && <div className="bp-sheet__text">{text}</div>}
      {children}
    </div>
  )
}
