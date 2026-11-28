"use client"

import { reviewCard } from "@/app/[locale]/(app)/deck-actions"
import { enqueue, isRetryable } from "@/lib/offline/outbox"
import type { PendingRating } from "./pending-ratings"

export type SendResult = "sent" | "queued"

/**
 * The one place where a committed rating leaves the session UI.
 *
 * What the scheduling backend receives today: card, rating, `reviewedAt` (when the learner
 * rated, not when it syncs) and `clientId` (idempotency key, becomes the review log id).
 *
 * `confidence` is collected and kept on the PendingRating, but `reviewCard` does not accept it
 * yet. When it does, pass `item.confidence` in the options below and in the outbox payload;
 * nothing else in the session has to change.
 *
 * Offline (or an expired session) goes to the outbox with the same ids, so a replay is a no-op.
 * Any other error is thrown: the queue keeps the rating and offers a retry.
 */
export async function sendReview(item: PendingRating): Promise<SendResult> {
  try {
    await reviewCard(item.cardId, item.rating, {
      reviewedAt: item.reviewedAt,
      clientId: item.clientId,
    })
    return "sent"
  } catch (error) {
    if (!isRetryable(error)) throw error
    await enqueue("review-card", {
      cardId: item.cardId,
      rating: item.rating,
      reviewedAt: item.reviewedAt,
      clientId: item.clientId,
    })
    return "queued"
  }
}
