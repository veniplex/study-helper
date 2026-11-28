"use client"

import * as React from "react"
import { MoreHorizontal, Pencil, Trash2 } from "lucide-react"
import { useTranslations } from "next-intl"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { cn } from "@/lib/utils"

/**
 * The "more" menu of a row or tile: edit and delete, always visible (no hover reveal) and
 * a 44px target. `label` is the item's name; the button announces "Actions for <name>".
 */
export function RowMenu({
  label,
  onEdit,
  onDelete,
  className,
}: {
  label: string
  onEdit: () => void
  onDelete: () => void
  className?: string
}) {
  const tCommon = useTranslations("common")
  const t = useTranslations("studies")
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <button
            type="button"
            className={cn("bp-iconbtn bg-transparent!", className)}
            aria-label={t("actionsFor", { name: label })}
          />
        }
      >
        <MoreHorizontal className="size-5" aria-hidden="true" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-44">
        <DropdownMenuItem onClick={onEdit}>
          <Pencil className="size-4" aria-hidden="true" />
          {tCommon("edit")}
        </DropdownMenuItem>
        <DropdownMenuItem variant="destructive" onClick={onDelete}>
          <Trash2 className="size-4" aria-hidden="true" />
          {tCommon("delete")}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
