"use client"

import * as React from "react"
import { Loader2 } from "lucide-react"
import { Sheet } from "@/components/bento"
import { useMediaQuery } from "@/components/layout/use-media-query"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"

/**
 * "Leave this session?" for review sessions and quiz runs. Not a delete confirmation: the
 * safe choice (keep going) is the primary button, leaving is the quiet outline one.
 */
export function LeaveConfirm({
  open,
  onOpenChange,
  title,
  text,
  keepLabel,
  leaveLabel,
  onLeave,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  title: string
  text: string
  keepLabel: string
  leaveLabel: string
  onLeave: () => Promise<void> | void
}) {
  const desktop = useMediaQuery("(min-width: 768px)")
  const [pending, setPending] = React.useState(false)

  async function leave() {
    setPending(true)
    try {
      await onLeave()
    } finally {
      setPending(false)
    }
  }

  const actions = (
    <div className="flex flex-col gap-3 md:flex-row-reverse md:justify-start">
      <Button onClick={() => onOpenChange(false)} disabled={pending}>
        {keepLabel}
      </Button>
      <Button variant="outline" onClick={leave} disabled={pending}>
        {pending && <Loader2 className="size-4 animate-spin" aria-hidden="true" />}
        {leaveLabel}
      </Button>
    </div>
  )

  if (!desktop) {
    return (
      <Sheet open={open} onOpenChange={onOpenChange} title={title} text={text}>
        {actions}
      </Sheet>
    )
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-sm" showCloseButton={false}>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{text}</DialogDescription>
        </DialogHeader>
        {actions}
      </DialogContent>
    </Dialog>
  )
}
