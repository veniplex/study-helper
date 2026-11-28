"use client"

import Dexie, { type EntityTable } from "dexie"

/**
 * Offline outbox: write actions performed while offline are queued in
 * IndexedDB and replayed when the connection returns.
 */

export type OutboxEntry = {
  id: number
  kind: "review-card" | "toggle-session"
  payload: Record<string, unknown>
  createdAt: number
}

const db = new Dexie("studyhelper-outbox") as Dexie & {
  outbox: EntityTable<OutboxEntry, "id">
}

db.version(1).stores({ outbox: "++id, kind, createdAt" })

export async function enqueue(
  kind: OutboxEntry["kind"],
  payload: Record<string, unknown>
): Promise<void> {
  const createdAt = Date.now()
  const stored = kind === "review-card" ? toReviewPayloadV2(payload, createdAt) : payload
  await db.outbox.add({ kind, payload: stored, createdAt } as OutboxEntry)
}

// ---- review-card entry format (versioned) ------------------------------------
//
// v1 (≤ 1.2.x): { cardId, rating } — no time, no id. Old entries still sit in
//   learners' IndexedDB after the upgrade and must replay.
// v2: { v: 2, cardId, rating, reviewedAt (ISO), clientId (UUID) }. `reviewedAt`
//   is when the learner reviewed (the server schedules from it, not from the
//   sync time); `clientId` is the idempotency key, so a replay of a review
//   the server already has is a no-op.
// A v1 entry is upgraded in place before its first replay: `reviewedAt` from
// the entry's `createdAt` (the moment it was queued, i.e. the review), and a
// fresh `clientId` that is persisted, so retries reuse it.

export type ReviewCardPayloadV2 = {
  v: 2
  cardId: string
  rating: number
  reviewedAt: string
  clientId: string
}

function newClientId(): string {
  return crypto.randomUUID()
}

/** Normalizes a review-card payload (v1 or v2) to v2. Pure apart from id generation. */
export function toReviewPayloadV2(
  payload: Record<string, unknown>,
  createdAt: number
): ReviewCardPayloadV2 {
  const reviewedAt =
    typeof payload.reviewedAt === "string" && !Number.isNaN(Date.parse(payload.reviewedAt))
      ? payload.reviewedAt
      : new Date(createdAt).toISOString()
  const clientId =
    typeof payload.clientId === "string" && payload.clientId ? payload.clientId : newClientId()
  return { v: 2, cardId: String(payload.cardId), rating: Number(payload.rating), reviewedAt, clientId }
}

/** Arguments for `reviewCard(cardId, rating, opts)` from a stored payload. */
export function reviewCardReplayArgs(
  payload: Record<string, unknown>
): [string, number, { reviewedAt?: string; clientId?: string }] {
  const opts: { reviewedAt?: string; clientId?: string } = {}
  if (typeof payload.reviewedAt === "string") opts.reviewedAt = payload.reviewedAt
  if (typeof payload.clientId === "string") opts.clientId = payload.clientId
  return [String(payload.cardId), Number(payload.rating), opts]
}

export async function pendingCount(): Promise<number> {
  return db.outbox.count()
}

/**
 * True for errors that indicate the network is unavailable. Deliberately
 * narrow: only fetch-shaped failures (or an offline browser) count. Treating
 * every TypeError as "offline" would silently queue genuine client bugs into
 * the outbox instead of surfacing them.
 */
export function isNetworkError(error: unknown): boolean {
  if (typeof navigator !== "undefined" && !navigator.onLine) return true
  return (
    error instanceof Error &&
    /fetch failed|networkerror|network request failed|load failed|failed to fetch/i.test(
      error.message
    )
  )
}

/**
 * True for the Next.js redirect a server action throws when the session has
 * expired (`requireSession()` → `redirect("/login")`). The client rejects the
 * action promise with this error, carrying a `NEXT_REDIRECT` digest.
 */
function isRedirectError(error: unknown): boolean {
  const digest = (error as { digest?: unknown } | null)?.digest
  return typeof digest === "string" && digest.startsWith("NEXT_REDIRECT")
}

/**
 * True when a replay failure says "not now" rather than "never": the network is
 * gone, or the session expired. Both are temporary, so the entry stays queued.
 * Anything else is permanent (e.g. the entity was deleted on another device)
 * and the entry is dropped — reported, never silently.
 */
export function isRetryable(error: unknown): boolean {
  return isNetworkError(error) || isRedirectError(error)
}

type Handlers = {
  [K in OutboxEntry["kind"]]: (payload: Record<string, unknown>) => Promise<unknown>
}

let flushing = false

export type FlushResult = { replayed: number; dropped: number }

/**
 * Replays all queued entries in order. Stops at the first retryable failure and
 * reports how many entries had to be discarded, so the caller can tell the user
 * that some of their offline work did not make it.
 */
export async function flush(handlers: Handlers): Promise<FlushResult> {
  if (flushing) return { replayed: 0, dropped: 0 }
  flushing = true
  let replayed = 0
  let dropped = 0
  try {
    const entries = await db.outbox.orderBy("createdAt").toArray()
    for (const entry of entries) {
      try {
        if (entry.kind === "review-card" && entry.payload.v !== 2) {
          // v1 entry: upgrade and persist before the first replay attempt.
          entry.payload = toReviewPayloadV2(entry.payload, entry.createdAt)
          await db.outbox.update(entry.id, { payload: entry.payload })
        }
        await handlers[entry.kind](entry.payload)
        await db.outbox.delete(entry.id)
        replayed++
      } catch (error) {
        if (isRetryable(error)) break // offline or signed out — retry later
        console.error("[outbox] discarding unreplayable entry", entry.kind, error)
        await db.outbox.delete(entry.id)
        dropped++
      }
    }
  } finally {
    flushing = false
  }
  return { replayed, dropped }
}
