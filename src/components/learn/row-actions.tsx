"use client"

import { Pencil, Trash2 } from "lucide-react"
import { IconButton } from "@/components/bento"

/**
 * Edit and delete for one row or card. Always visible (no hover reveal, so touch and keyboard
 * users find them), 44px targets, and each button names the item it acts on.
 */
export function RowActions({
  editLabel,
  deleteLabel,
  onEdit,
  onDelete,
}: {
  /** "Edit Linear algebra": names the item. */
  editLabel: string
  deleteLabel: string
  onEdit: () => void
  onDelete: () => void
}) {
  return (
    <div className="flex shrink-0 items-center gap-1">
      <IconButton label={editLabel} onClick={onEdit}>
        <Pencil className="size-5" aria-hidden="true" />
      </IconButton>
      <IconButton label={deleteLabel} onClick={onDelete}>
        <Trash2 className="size-5" aria-hidden="true" />
      </IconButton>
    </div>
  )
}
