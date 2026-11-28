"use client"

import * as React from "react"

import { cn } from "@/lib/utils"
import {
  Sheet as SheetRoot,
  SheetContent,
  SheetDescription,
  SheetTitle,
} from "@/components/ui/sheet"

type SheetProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
  title: React.ReactNode
  text?: React.ReactNode
  /** Up to two block buttons. The safe choice is the primary one. */
  children?: React.ReactNode
  className?: string
}

/**
 * Modal bottom sheet for confirmations and short forms: scrim, focus trap, Escape and
 * outside-click dismiss come from the dialog primitive; the look is the Bento sheet.
 */
export function Sheet({ open, onOpenChange, title, text, children, className }: SheetProps) {
  return (
    <SheetRoot open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="bottom"
        showCloseButton={false}
        className={cn("gap-4 px-5 pt-0 pb-6", className)}
      >
        <SheetTitle className="m-0">{title}</SheetTitle>
        {text && <SheetDescription className="bp-text-md">{text}</SheetDescription>}
        {children}
      </SheetContent>
    </SheetRoot>
  )
}
