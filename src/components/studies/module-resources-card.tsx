"use client"

import * as React from "react"
import { ExternalLink } from "lucide-react"
import { useTranslations } from "next-intl"
import { deleteResource } from "@/app/[locale]/(app)/studies/actions"
import { useRouter } from "@/i18n/navigation"
import { List } from "@/components/bento"
import { ConfirmDeleteDialog } from "@/components/studies/confirm-delete-dialog"
import { ResourceDialog, type ResourceData } from "@/components/studies/resource-dialog"
import { RowMenu } from "@/components/studies/row-menu"
import type { ResourceType } from "@/db/schema/studies"

export type ResourceRow = ResourceData & { type: ResourceType }

/** Links and logins for a course (Moodle, ILIAS, file share ...) as list rows. */
export function ModuleResourcesCard({
  moduleId,
  resources,
}: {
  moduleId: string
  resources: ResourceRow[]
}) {
  const t = useTranslations("studies.resources")
  const router = useRouter()
  const [editing, setEditing] = React.useState<ResourceRow | null>(null)
  const [deleting, setDeleting] = React.useState<ResourceRow | null>(null)

  return (
    <section aria-label={t("title")} className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-3 px-1">
        <div>
          <h2 className="bp-tile__eyebrow m-0">{t("title")}</h2>
          <p className="bp-row__sub m-0">{t("description")}</p>
        </div>
        <ResourceDialog moduleId={moduleId} />
      </div>
      <List>
        {resources.length === 0 ? (
          <div className="bp-row">
            <span className="bp-row__sub">{t("empty")}</span>
          </div>
        ) : (
          resources.map((r) => (
            <div key={r.id} className="bp-row">
              <span className="bp-row__text">
                <a
                  href={r.url}
                  target="_blank"
                  rel="noreferrer"
                  className="bp-row__title text-accent-brand inline-flex min-h-6 items-center gap-1 underline-offset-4 hover:underline"
                >
                  {r.name}
                  <ExternalLink className="size-3.5" aria-hidden="true" />
                  <span className="sr-only">{t("opensNewTab")}</span>
                </a>
                <span className="bp-row__sub">
                  {[t(`types.${r.type}`), r.username, r.note].filter(Boolean).join(" · ")}
                </span>
              </span>
              <RowMenu
                label={r.name}
                onEdit={() => setEditing(r)}
                onDelete={() => setDeleting(r)}
              />
            </div>
          ))
        )}
      </List>

      {editing && (
        <ResourceDialog
          key={editing.id}
          moduleId={moduleId}
          resource={editing}
          open
          onOpenChange={(o) => !o && setEditing(null)}
        />
      )}
      <ConfirmDeleteDialog
        open={deleting !== null}
        onOpenChange={(o) => !o && setDeleting(null)}
        label={deleting?.name ?? ""}
        onConfirm={async () => {
          if (deleting) await deleteResource(deleting.id)
          router.refresh()
        }}
      />
    </section>
  )
}
