import { notFound } from "next/navigation"
import { getTranslations } from "next-intl/server"
import { and, asc, desc, eq, gt, lte, sql } from "drizzle-orm"
import { db } from "@/db"
import { deck, flashcard, studyModule } from "@/db/schema"
import { requireSession } from "@/lib/auth/session"
import { StudySession } from "@/components/learn/study-session"
import { getSessionNext } from "@/components/learn/session/next-step"

export type StudyMode = "due" | "order" | "random" | "wrong" | "least"

export default async function ModuleStudyPage({
  params,
  searchParams,
}: {
  params: Promise<{ programId: string; moduleId: string; deckId: string }>
  searchParams: Promise<{ mode?: string; count?: string }>
}) {
  const { programId, moduleId, deckId } = await params
  const { mode: rawMode, count: rawCount } = await searchParams
  const session = await requireSession()

  const mode: StudyMode = ["due", "order", "random", "wrong", "least"].includes(rawMode ?? "")
    ? (rawMode as StudyMode)
    : "due"
  const count = Math.min(Math.max(Number(rawCount) || 50, 1), 100)

  const deckRow = await db.query.deck.findFirst({
    where: and(eq(deck.id, deckId), eq(deck.userId, session.user.id)),
  })
  if (!deckRow || deckRow.moduleId !== moduleId) notFound()

  // Include the FSRS scheduling fields so StudySession can render the
  // client-side next-interval preview on the rating buttons (E8).
  const base = {
    columns: {
      id: true,
      front: true,
      back: true,
      due: true,
      stability: true,
      difficulty: true,
      elapsedDays: true,
      scheduledDays: true,
      learningSteps: true,
      reps: true,
      lapses: true,
      state: true,
      lastReview: true,
    } as const,
    limit: count,
  }
  const cards = await (() => {
    switch (mode) {
      case "order":
        return db.query.flashcard.findMany({
          ...base,
          where: eq(flashcard.deckId, deckId),
          orderBy: [asc(flashcard.createdAt)],
        })
      case "random":
        return db.query.flashcard.findMany({
          ...base,
          where: eq(flashcard.deckId, deckId),
          orderBy: sql`random()`,
        })
      case "wrong":
        return db.query.flashcard.findMany({
          ...base,
          where: and(eq(flashcard.deckId, deckId), gt(flashcard.lapses, 0)),
          orderBy: [desc(flashcard.lapses)],
        })
      case "least":
        return db.query.flashcard.findMany({
          ...base,
          where: eq(flashcard.deckId, deckId),
          orderBy: [asc(flashcard.reps), asc(flashcard.createdAt)],
        })
      default:
        return db.query.flashcard.findMany({
          ...base,
          where: and(eq(flashcard.deckId, deckId), lte(flashcard.due, new Date())),
          orderBy: [asc(flashcard.due)],
        })
    }
  })()

  const [moduleRow, tDecks] = await Promise.all([
    db.query.studyModule.findFirst({ where: eq(studyModule.id, moduleId), columns: { name: true } }),
    getTranslations("learn.decks"),
  ])
  const deckName = deckRow.kind === "mistakes" ? tDecks("mistakesName") : deckRow.name
  const studyCards = cards.map((card) => ({ ...card, deckName, courseName: moduleRow?.name }))
  const next = await getSessionNext(session.user.id, studyCards)

  // Always render StudySession — the empty state and completion screen live
  // inside it and are driven entirely by client state, so the session survives
  // re-renders and reviewCard's dashboard revalidation never unmounts them.
  return (
    <StudySession
      key={studyCards.map((c) => c.id).join(",")}
      variant="deck"
      backHref={`/studies/${programId}/${moduleId}/decks/${deckId}`}
      cards={studyCards}
      moduleId={moduleId}
      next={next}
    />
  )
}
