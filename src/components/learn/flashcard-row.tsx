"use client"

import * as React from "react"
import { useTranslations } from "next-intl"
import { useRouter } from "@/i18n/navigation"
import { deleteCard } from "@/app/[locale]/(app)/deck-actions"
import { EditCardDialog } from "@/components/learn/deck-dialogs"
import { RowActions } from "@/components/learn/row-actions"
import { ConfirmDeleteDialog } from "@/components/studies/confirm-delete-dialog"

/** One card in the deck list: front, back, and named edit/delete. */
export function FlashcardRow({
  card,
}: {
  card: { id: string; front: string; back: string }
}) {
  const t = useTranslations("learn.decks")
  const router = useRouter()
  const [editOpen, setEditOpen] = React.useState(false)
  const [deleteOpen, setDeleteOpen] = React.useState(false)
  const name = card.front.replace(/\s+/g, " ").slice(0, 40)

  return (
    <>
      <li className="bp-flashrow">
        <div className="bp-flashrow__text">
          <span className="bp-flashrow__front">{card.front}</span>
          <span className="bp-flashrow__back">{card.back}</span>
        </div>
        <RowActions
          editLabel={t("editNamed", { name })}
          deleteLabel={t("deleteNamed", { name })}
          onEdit={() => setEditOpen(true)}
          onDelete={() => setDeleteOpen(true)}
        />
      </li>
      <EditCardDialog
        cardId={card.id}
        initialFront={card.front}
        initialBack={card.back}
        open={editOpen}
        onOpenChange={setEditOpen}
      />
      <ConfirmDeleteDialog
        open={deleteOpen}
        onOpenChange={setDeleteOpen}
        label={name}
        consequence={t("deleteCardConsequence")}
        onConfirm={async () => {
          await deleteCard(card.id)
          router.refresh()
        }}
      />
    </>
  )
}
