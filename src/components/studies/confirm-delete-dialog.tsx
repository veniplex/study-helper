"use client"

import { useTranslations } from "next-intl"
import { ConfirmDialog } from "@/components/confirm-dialog"

/** Confirm-delete for a named item; a thin wrapper over the shared ConfirmDialog. */
export function ConfirmDeleteDialog({
  open,
  onOpenChange,
  label,
  consequence,
  onConfirm,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** Name of the item that will be deleted. */
  label: string
  /** Overrides the generic "all contained data will be lost" sentence. */
  consequence?: string
  onConfirm: () => Promise<void>
}) {
  const t = useTranslations("confirm")
  const tStudies = useTranslations("studies")
  return (
    <ConfirmDialog
      open={open}
      onOpenChange={onOpenChange}
      title={label ? t("deleteTitle", { name: label }) : t("deleteTitleGeneric")}
      consequence={consequence ?? tStudies("deleteConfirm")}
      onConfirm={onConfirm}
    />
  )
}
