/**
 * Time estimate for today's queue (pure, see queue-minutes.test.ts).
 *
 * The app has no measured time per card yet. Until the session queue of the new backend
 * reports real estimates, the heuristic is: 20 seconds per due card (read, recall, rate),
 * counting at most 100 cards because a due session loads 100 at a time (`SESSION_LIMIT`
 * in study/due/page.tsx), plus the full length of today's open planned sessions.
 */
export const SECONDS_PER_CARD = 20
export const MAX_QUEUE_CARDS = 100

export function cardMinutes(dueCards: number): number {
  const cards = Math.min(Math.max(0, Math.floor(dueCards)), MAX_QUEUE_CARDS)
  return Math.ceil((cards * SECONDS_PER_CARD) / 60)
}

export function estimateQueueMinutes({
  dueCards,
  plannedMinutes,
}: {
  dueCards: number
  /** Minutes of today's planned sessions that are not done yet. */
  plannedMinutes: number
}): number {
  return cardMinutes(dueCards) + Math.max(0, Math.round(plannedMinutes))
}
