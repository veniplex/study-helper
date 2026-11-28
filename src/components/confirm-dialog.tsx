"use client"

import * as React from "react"
import { Loader2 } from "lucide-react"
import { useTranslations } from "next-intl"
import { toast } from "sonner"
import { Sheet } from "@/components/bento"
import { useMediaQuery } from "@/components/layout/use-media-query"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"

export type ConfirmDialogProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** What is about to happen, as a question: "Delete Linear algebra?". */
  title: string
  /** The consequence in one sentence: what is lost and whether it can be undone. */
  consequence: string
  /** Label of the destructive button. Defaults to "Delete". */
  confirmLabel?: string
  onConfirm: () => Promise<void> | void
}

/**
 * The one confirmation for destructive actions: a Bento Sheet on phones, a Dialog
 * from 768px. Names the item and the consequence; the safe choice (cancel) is the
 * primary action, the destructive one is the outlined danger button.
 */
export function ConfirmDialog({
  open,
  onOpenChange,
  title,
  consequence,
  confirmLabel,
  onConfirm,
}: ConfirmDialogProps) {
  const tCommon = useTranslations("common")
  const desktop = useMediaQuery("(min-width: 768px)")
  const [pending, setPending] = React.useState(false)

  async function confirm() {
    setPending(true)
    try {
      await onConfirm()
      onOpenChange(false)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error))
    } finally {
      setPending(false)
    }
  }

  const actions = (
    <div className="flex flex-col gap-3 md:flex-row-reverse md:justify-start">
      <Button onClick={() => onOpenChange(false)} disabled={pending}>
        {tCommon("cancel")}
      </Button>
      <Button variant="destructive" onClick={confirm} disabled={pending}>
        {pending && <Loader2 className="size-4 animate-spin" aria-hidden="true" />}
        {confirmLabel ?? tCommon("delete")}
      </Button>
    </div>
  )

  if (!desktop) {
    return (
      <Sheet open={open} onOpenChange={onOpenChange} title={title} text={consequence}>
        {actions}
      </Sheet>
    )
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-sm" showCloseButton={false}>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{consequence}</DialogDescription>
        </DialogHeader>
        {actions}
      </DialogContent>
    </Dialog>
  )
}

type ConfirmOptions = Pick<ConfirmDialogProps, "title" | "consequence" | "confirmLabel">

/**
 * Promise-style confirmation for handlers that used `window.confirm`:
 *
 *   const { confirm, confirmDialog } = useConfirm()
 *   if (!(await confirm({ title, consequence }))) return
 *   ...
 *   return <>{...}{confirmDialog}</>
 */
export function useConfirm() {
  const [options, setOptions] = React.useState<ConfirmOptions | null>(null)
  const resolver = React.useRef<((ok: boolean) => void) | null>(null)

  const settle = React.useCallback((ok: boolean) => {
    resolver.current?.(ok)
    resolver.current = null
    setOptions(null)
  }, [])

  const confirm = React.useCallback((next: ConfirmOptions) => {
    resolver.current?.(false)
    return new Promise<boolean>((resolve) => {
      resolver.current = resolve
      setOptions(next)
    })
  }, [])

  const confirmDialog = options ? (
    <ConfirmDialog
      open
      onOpenChange={(o) => {
        if (!o) settle(false)
      }}
      title={options.title}
      consequence={options.consequence}
      confirmLabel={options.confirmLabel}
      onConfirm={() => settle(true)}
    />
  ) : null

  return { confirm, confirmDialog }
}
