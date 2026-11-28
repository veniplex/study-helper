import { notFound } from "next/navigation"
import { and, asc, eq } from "drizzle-orm"
import { getTranslations } from "next-intl/server"
import { db } from "@/db"
import { deck, flashcard } from "@/db/schema"
import { requireSession } from "@/lib/auth/session"
import { listAvailableModels } from "@/lib/ai/registry"
import { Link } from "@/i18n/navigation"
import { AddCardForm, GenerateCardsDialog } from "@/components/learn/deck-dialogs"
import { FlashcardRow } from "@/components/learn/flashcard-row"
import { ImportCardsButton } from "@/components/learn/import-cards-button"
import { EmptyState } from "@/components/ui/empty-state"
import { buttonVariants } from "@/components/ui/button"
import { cn } from "@/lib/utils"
import { Layers } from "lucide-react"

export default async function ModuleDeckDetailPage({
  params,
}: {
  params: Promise<{ programId: string; moduleId: string; deckId: string }>
}) {
  const { programId, moduleId, deckId } = await params
  const session = await requireSession()
  const t = await getTranslations("learn.decks")
  const basePath = `/studies/${programId}/${moduleId}`

  const [deckRow, { defaultModel }] = await Promise.all([
    db.query.deck.findFirst({
      where: and(eq(deck.id, deckId), eq(deck.userId, session.user.id)),
      with: { cards: { orderBy: [asc(flashcard.createdAt)] } },
    }),
    listAvailableModels(),
  ])
  if (!deckRow || deckRow.moduleId !== moduleId) notFound()

  const now = new Date()
  const dueCount = deckRow.cards.filter((c) => c.due <= now).length

  const displayName = deckRow.kind === "mistakes" ? t("mistakesName") : deckRow.name

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-1">
        <h2 className="bp-title-md m-0">{displayName}</h2>
        <p className="bp-text-sm m-0 text-muted-foreground">
          {t("cards", { count: deckRow.cards.length })}
          {dueCount > 0 && <> · {t("dueCount", { count: dueCount })}</>}
        </p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {dueCount > 0 && (
          <Link
            href={`${basePath}/decks/${deckRow.id}/study`}
            className={cn(buttonVariants({ variant: "accent" }), "no-underline")}
          >
            {t("studyDue", { count: dueCount })}
          </Link>
        )}
        <ImportCardsButton deckId={deckRow.id} />
        <GenerateCardsDialog deckId={deckRow.id} aiAvailable={Boolean(defaultModel)} />
      </div>

      <section aria-label={t("cardsInDeck")} className="flex flex-col gap-2">
        {deckRow.cards.length === 0 ? (
          <EmptyState icon={Layers} title={t("noCards")} />
        ) : (
          <ul className="m-0 flex list-none flex-col gap-2 p-0">
            {deckRow.cards.map((card) => (
              <FlashcardRow key={card.id} card={{ id: card.id, front: card.front, back: card.back }} />
            ))}
          </ul>
        )}
      </section>

      <AddCardForm deckId={deckRow.id} />
    </div>
  )
}
