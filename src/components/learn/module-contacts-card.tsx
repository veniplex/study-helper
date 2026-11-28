"use client"

import * as React from "react"
import { Loader2, Mail, Plus } from "lucide-react"
import { useTranslations } from "next-intl"
import { toast } from "sonner"
import { useRouter } from "@/i18n/navigation"
import {
  createContact,
  deleteContact,
  updateContact,
} from "@/app/[locale]/(app)/studies/contact-actions"
import { List } from "@/components/bento"
import { ConfirmDeleteDialog } from "@/components/studies/confirm-delete-dialog"
import { RowMenu } from "@/components/studies/row-menu"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"

export type ModuleContact = {
  id: string
  name: string
  email: string | null
  role: string | null
}

/** People for a course (lecturer, tutor, examiner) as list rows with edit and delete. */
export function ModuleContactsCard({
  moduleId,
  contacts,
}: {
  moduleId: string
  contacts: ModuleContact[]
}) {
  const t = useTranslations("studies.contacts")
  const tCommon = useTranslations("common")
  const router = useRouter()
  const [editing, setEditing] = React.useState<ModuleContact | null>(null)
  const [open, setOpen] = React.useState(false)
  const [pending, setPending] = React.useState(false)
  const [deleteTarget, setDeleteTarget] = React.useState<ModuleContact | null>(null)

  function openNew() {
    setEditing(null)
    setOpen(true)
  }
  function openEdit(c: ModuleContact) {
    setEditing(c)
    setOpen(true)
  }

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const form = new FormData(e.currentTarget)
    const payload = {
      name: String(form.get("name")),
      email: String(form.get("email") || "") || null,
      role: String(form.get("role") || "") || null,
    }
    setPending(true)
    try {
      if (editing) await updateContact(editing.id, payload)
      else await createContact(moduleId, payload)
      setOpen(false)
      router.refresh()
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error))
    } finally {
      setPending(false)
    }
  }

  async function onDelete(id: string) {
    try {
      await deleteContact(id)
      router.refresh()
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error))
    }
  }

  return (
    <section aria-label={t("title")} className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-3 px-1">
        <div>
          <h2 className="bp-tile__eyebrow m-0">{t("title")}</h2>
          <p className="bp-row__sub m-0">{t("description")}</p>
        </div>
        <Button variant="outline" size="sm" onClick={openNew}>
          <Plus className="size-4" aria-hidden="true" />
          {t("add")}
        </Button>
      </div>
      <List>
        {contacts.length === 0 ? (
          <div className="bp-row">
            <span className="bp-row__sub">{t("empty")}</span>
          </div>
        ) : (
          contacts.map((c) => (
            <div key={c.id} className="bp-row">
              <span className="bp-row__text">
                <span className="bp-row__title">{c.name}</span>
                {c.role && <span className="bp-row__sub">{c.role}</span>}
              </span>
              <span className="flex shrink-0 items-center gap-1">
                {c.email && (
                  <a
                    href={`mailto:${c.email}`}
                    className="bp-iconbtn text-accent-brand bg-transparent!"
                    aria-label={`${t("email")}: ${c.email}`}
                  >
                    <Mail className="size-5" aria-hidden="true" />
                  </a>
                )}
                <RowMenu
                  label={c.name}
                  onEdit={() => openEdit(c)}
                  onDelete={() => setDeleteTarget(c)}
                />
              </span>
            </div>
          ))
        )}
      </List>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("add")}</DialogTitle>
          </DialogHeader>
          <form onSubmit={onSubmit} className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="c-name">{t("name")}</Label>
              <Input id="c-name" name="name" defaultValue={editing?.name ?? ""} required />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="c-email">{t("email")}</Label>
              <Input id="c-email" name="email" type="email" defaultValue={editing?.email ?? ""} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="c-role">{t("role")}</Label>
              <Input
                id="c-role"
                name="role"
                placeholder={t("rolePlaceholder")}
                defaultValue={editing?.role ?? ""}
              />
            </div>
            <div className="flex justify-end gap-2">
              <Button type="button" variant="outline" onClick={() => setOpen(false)}>
                {tCommon("cancel")}
              </Button>
              <Button type="submit" disabled={pending}>
                {pending && <Loader2 className="size-4 animate-spin" />}
                {tCommon("save")}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      <ConfirmDeleteDialog
        open={deleteTarget !== null}
        onOpenChange={(o) => !o && setDeleteTarget(null)}
        label={deleteTarget?.name ?? ""}
        onConfirm={async () => {
          if (deleteTarget) await onDelete(deleteTarget.id)
        }}
      />
    </section>
  )
}
