"use client"

import * as React from "react"
import { Trash2 } from "lucide-react"
import { useTranslations } from "next-intl"
import { toast } from "sonner"
import { useRouter } from "@/i18n/navigation"
import { useConfirm } from "@/components/confirm-dialog"
import { Button } from "@/components/ui/button"

export function DeleteButton({
  action,
  redirectTo,
  size = "icon-sm",
  name,
}: {
  action: () => Promise<{ ok: boolean }>
  redirectTo?: string
  size?: "icon-sm" | "sm"
  /** Name of the item, shown in the confirmation. */
  name?: string
}) {
  const t = useTranslations("studies")
  const tConfirm = useTranslations("confirm")
  const tCommon = useTranslations("common")
  const router = useRouter()
  const [pending, setPending] = React.useState(false)
  const { confirm, confirmDialog } = useConfirm()

  async function onDelete() {
    const ok = await confirm({
      title: name ? tConfirm("deleteTitle", { name }) : tConfirm("deleteTitleGeneric"),
      consequence: t("deleteConfirm"),
    })
    if (!ok) return
    setPending(true)
    try {
      await action()
      toast.success(t("deleted"))
      if (redirectTo) router.push(redirectTo)
      router.refresh()
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error))
    } finally {
      setPending(false)
    }
  }

  return (
    <>
      <Button variant="ghost" size={size} onClick={onDelete} disabled={pending}>
        <Trash2 className="text-destructive size-3.5" aria-hidden="true" />
        <span className="sr-only">
          {name ? `${tCommon("delete")}: ${name}` : tCommon("delete")}
        </span>
      </Button>
      {confirmDialog}
    </>
  )
}
