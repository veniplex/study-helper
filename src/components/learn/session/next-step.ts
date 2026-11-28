import "server-only"
import { getDueCardCount, getTodaySessions } from "@/lib/dashboard/today-plan"
import { getUserToday } from "@/lib/today-server"
import type { SessionNext } from "./session-summary"

/**
 * What the summary of a card session offers next, worked out when the session opens:
 * due cards that are not part of it, and today's first open planned session.
 */
export async function getSessionNext(
  userId: string,
  sessionCards: readonly { due?: Date }[]
): Promise<SessionNext> {
  const now = new Date()
  const today = await getUserToday(userId)
  const [dueTotal, sessions] = await Promise.all([getDueCardCount(userId), getTodaySessions(userId, today)])
  const inSession = sessionCards.filter((c) => c.due != null && c.due <= now).length
  const open = sessions.find((s) => !s.done)
  return {
    moreDue: Math.max(0, dueTotal - inSession),
    plannedHref: open ? `/plan/${open.semesterId}` : null,
  }
}
