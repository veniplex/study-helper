"use client"

import * as React from "react"
import { Layers, Play, Wand2 } from "lucide-react"
import { useTranslations } from "next-intl"
import { Link, useRouter } from "@/i18n/navigation"
import { deleteDeck } from "@/app/[locale]/(app)/deck-actions"
import { AiBadge } from "@/components/ai/ai-badge"
import { Badge } from "@/components/bento"
import { EditDeckDialog } from "@/components/learn/deck-dialogs"
import { RowActions } from "@/components/learn/row-actions"
import { ConfirmDeleteDialog } from "@/components/studies/confirm-delete-dialog"
import { buttonVariants } from "@/components/ui/button"
import { cn } from "@/lib/utils"

export type DeckCardData = {
  id: string
  name: string
  description: string | null
  aiGenerated: boolean
  /** `"mistakes"` decks are auto-created from wrong quiz answers (system-owned). */
  kind: "normal" | "mistakes"
  cardCount: number
  dueCount: number
}

/** One deck as a tile: name, size, what is due, one study button, named edit and delete. */
export function DeckCard({ deck, basePath }: { deck: DeckCardData; basePath: string }) {
  const t = useTranslations("learn.decks")
  const router = useRouter()
  // A mistakes deck is system-owned: render a stable localized label regardless of the
  // (locale-at-creation) name stored in the DB.
  const isMistakes = deck.kind === "mistakes"
  const displayName = isMistakes ? t("mistakesName") : deck.name
  const [editOpen, setEditOpen] = React.useState(false)
  const [deleteOpen, setDeleteOpen] = React.useState(false)

  return (
    <>
      <article className="bp-itemcard">
        <div className="bp-itemcard__head">
          <span className="bp-itemcard__glyph" aria-hidden="true">
            <Layers className="size-5" />
          </span>
          <Link href={`${basePath}/decks/${deck.id}`} className="bp-itemcard__title">
            {displayName}
          </Link>
          <RowActions
            editLabel={t("editNamed", { name: displayName })}
            deleteLabel={t("deleteNamed", { name: displayName })}
            onEdit={() => setEditOpen(true)}
            onDelete={() => setDeleteOpen(true)}
          />
        </div>
        <div className="bp-itemcard__meta">
          <span>{t("cards", { count: deck.cardCount })}</span>
          {deck.dueCount > 0 && <Badge variant="soft">{t("dueCount", { count: deck.dueCount })}</Badge>}
          {isMistakes && (
            <Badge variant="soft" title={t("mistakesTooltip")}>
              <Wand2 className="size-3" aria-hidden="true" />
              {t("mistakesBadge")}
            </Badge>
          )}
          {deck.aiGenerated && <AiBadge iconOnly />}
        </div>
        <Link
          href={`${basePath}/decks/${deck.id}/study`}
          className={cn(buttonVariants({ size: "sm" }), "w-full no-underline")}
        >
          <Play className="size-4" aria-hidden="true" />
          {t("study")}
        </Link>
      </article>
      <EditDeckDialog
        deckId={deck.id}
        initialName={deck.name}
        initialDescription={deck.description}
        open={editOpen}
        onOpenChange={setEditOpen}
      />
      <ConfirmDeleteDialog
        open={deleteOpen}
        onOpenChange={setDeleteOpen}
        label={displayName}
        consequence={t("deleteDeckConsequence")}
        onConfirm={async () => {
          await deleteDeck(deck.id)
          router.refresh()
        }}
      />
    </>
  )
}
