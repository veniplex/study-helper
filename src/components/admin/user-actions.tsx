"use client"

import { MoreHorizontal } from "lucide-react"
import { useTranslations } from "next-intl"
import { toast } from "sonner"
import { useRouter } from "@/i18n/navigation"
import { useConfirm } from "@/components/confirm-dialog"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { authClient } from "@/lib/auth/client"

export function UserActions({
  userId,
  role,
  banned,
  isSelf,
  name,
}: {
  userId: string
  role: string
  banned: boolean
  isSelf: boolean
  /** Shown in the delete confirmation. */
  name?: string
}) {
  const t = useTranslations("admin.users")
  const tConfirm = useTranslations("confirm")
  const tCommon = useTranslations("common")
  const { confirm, confirmDialog } = useConfirm()
  const router = useRouter()

  async function run(fn: () => Promise<{ error: { message?: string } | null }>) {
    const { error } = await fn()
    if (error) {
      toast.error(error.message)
      return
    }
    toast.success(t("updated"))
    router.refresh()
  }

  if (isSelf) return null

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={<Button variant="ghost" size="icon-sm" aria-label={tCommon("moreOptions")} />}
        >
          <MoreHorizontal className="size-4" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem
            onClick={() =>
              run(() =>
                authClient.admin.setRole({ userId, role: role === "admin" ? "user" : "admin" })
              )
            }
          >
            {role === "admin" ? t("makeUser") : t("makeAdmin")}
          </DropdownMenuItem>
          <DropdownMenuItem
            onClick={() =>
              run(() =>
                banned
                  ? authClient.admin.unbanUser({ userId })
                  : authClient.admin.banUser({ userId })
              )
            }
          >
            {banned ? t("unban") : t("ban")}
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem
            variant="destructive"
            onClick={async () => {
              const ok = await confirm({
                title: name ? tConfirm("deleteTitle", { name }) : tConfirm("deleteTitleGeneric"),
                consequence: t("deleteConfirm"),
              })
              if (ok) await run(() => authClient.admin.removeUser({ userId }))
            }}
          >
            {t("delete")}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      {confirmDialog}
    </>
  )
}
