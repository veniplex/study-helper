"use client"

import * as React from "react"
import { Link2 } from "lucide-react"
import { useTranslations } from "next-intl"
import { toast } from "sonner"
import { useRouter } from "@/i18n/navigation"
import { FormDialog } from "@/components/form-dialog"
import { TextField } from "@/components/bento"
import { createLinkMaterial } from "@/app/[locale]/(app)/materials-actions"

/** "Add link": a link is a material too (no file, no processing). */
export function LinkDialog({ moduleId, folderId }: { moduleId: string; folderId: string | null }) {
  const t = useTranslations("materials")
  const router = useRouter()
  return (
    <FormDialog
      title={t("addLink")}
      triggerVariant="outline"
      triggerSize="sm"
      trigger={
        <>
          <Link2 aria-hidden="true" />
          {t("addLink")}
        </>
      }
      onSubmit={async (form) => {
        await createLinkMaterial({
          moduleId,
          name: String(form.get("name")),
          url: String(form.get("url")),
          folderId,
        })
        toast.success(t("uploaded"))
        router.refresh()
      }}
    >
      <TextField label={t("name")} name="name" required maxLength={300} />
      <TextField label={t("url")} name="url" type="url" placeholder="https://" required />
    </FormDialog>
  )
}
