import { and, asc, count, eq, inArray, lte } from "drizzle-orm"
import { db } from "@/db"
import { deck, flashcard } from "@/db/schema"
import { requireSession } from "@/lib/auth/session"
import { StudySession } from "@/components/learn/study-session"
import { getSessionNext } from "@/components/learn/session/next-step"

const SESSION_LIMIT = 100

/** Global "study everything due" session across all of the user's decks. */
export default async function DueStudyPage() {
  const session = await requireSession()

  const userDecks = await db.query.deck.findMany({
    where: eq(deck.userId, session.user.id),
    columns: { id: true },
  })
  const deckIds = userDecks.map((d) => d.id)

  const now = new Date()
  const [cards, totalRows] = deckIds.length
    ? await Promise.all([
        db.query.flashcard.findMany({
          // FSRS fields included for the rating-button interval preview (E8).
          with: { deck: { columns: { name: true }, with: { module: { columns: { name: true } } } } },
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
          },
          where: (f, { and: a }) => a(inArray(f.deckId, deckIds), lte(f.due, now)),
          orderBy: [asc(flashcard.due)],
          limit: SESSION_LIMIT,
        }),
        db
          .select({ value: count() })
          .from(flashcard)
          .where(and(inArray(flashcard.deckId, deckIds), lte(flashcard.due, now))),
      ])
    : [[], [{ value: 0 }]]

  const studyCards = cards.map(({ deck: d, ...card }) => ({
    ...card,
    deckName: d?.name,
    courseName: d?.module?.name,
  }))
  const next = await getSessionNext(session.user.id, studyCards)

  return (
    <StudySession
      // A fresh set of cards (after "more due cards") starts a fresh session.
      key={studyCards.map((c) => c.id).join(",")}
      variant="due"
      backHref="/"
      cards={studyCards}
      totalDue={totalRows[0]?.value ?? cards.length}
      next={next}
    />
  )
}
