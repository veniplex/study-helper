import type { Confidence } from "@/components/bento"
import type { ReviewRating } from "@/lib/learning/fsrs"

/**
 * The review session holds each rating locally for a few seconds so it can be undone, then
 * commits it. This module is the whole mechanism, free of React and of the network:
 *
 *  - `hold` keeps exactly one rating pending. Rating the next card commits the previous one
 *    first, so at most one rating is ever uncommitted.
 *  - `undo` discards the pending rating (nothing was sent, so there is nothing to revert).
 *  - A pending rating commits after `delayMs`, or on `flush()` (exit, summary, tab hidden).
 *  - Every rating stays in the `store` until its commit succeeded, so a closed tab or a refresh
 *    loses nothing: `recover()` re-sends what is left. All commits carry a `clientId` that the
 *    server uses as idempotency key, which makes re-sending safe.
 *  - A commit that throws moves the rating to `failed`; it is kept and retried on demand.
 */

export type PendingRating = {
  cardId: string
  rating: ReviewRating
  /** Idempotency key (UUID): becomes the id of the review log row. */
  clientId: string
  /** ISO time of the review; the server schedules from it, not from the sync time. */
  reviewedAt: string
  /** Confidence given before the answer was shown, if any. */
  confidence: Confidence | null
}

export interface UnsyncedStore {
  load(): PendingRating[]
  save(items: PendingRating[]): void
}

export type QueueSnapshot = {
  pending: PendingRating | null
  /** Commits that are on their way. */
  inflight: number
  /** Commits that failed and are kept for a retry. */
  failed: readonly PendingRating[]
}

export const DEFAULT_COMMIT_DELAY_MS = 8000

/** UUID for the idempotency key; crypto.randomUUID needs a secure context, so fall back. */
export function newClientId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") return crypto.randomUUID()
  const b = crypto.getRandomValues(new Uint8Array(16))
  b[6] = (b[6]! & 0x0f) | 0x40
  b[8] = (b[8]! & 0x3f) | 0x80
  const h = [...b].map((x) => x.toString(16).padStart(2, "0")).join("")
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`
}

type Options = {
  commit: (item: PendingRating) => Promise<void>
  store?: UnsyncedStore
  delayMs?: number
  setTimer?: (fn: () => void, ms: number) => unknown
  clearTimer?: (handle: unknown) => void
}

export class RatingCommitQueue {
  private pending: PendingRating | null = null
  private failed: PendingRating[] = []
  private readonly inflight = new Map<string, Promise<void>>()
  private readonly items = new Map<string, PendingRating>()
  private timer: unknown = null
  private snapshot: QueueSnapshot = { pending: null, inflight: 0, failed: [] }
  private readonly listeners = new Set<() => void>()
  private readonly commitFn: Options["commit"]
  private readonly store?: UnsyncedStore
  private readonly delayMs: number
  private readonly setTimer: NonNullable<Options["setTimer"]>
  private readonly clearTimer: NonNullable<Options["clearTimer"]>

  constructor(options: Options) {
    this.commitFn = options.commit
    this.store = options.store
    this.delayMs = options.delayMs ?? DEFAULT_COMMIT_DELAY_MS
    this.setTimer = options.setTimer ?? ((fn, ms) => setTimeout(fn, ms))
    this.clearTimer = options.clearTimer ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>))
  }

  // useSyncExternalStore contract
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }
  getSnapshot = (): QueueSnapshot => this.snapshot

  /** Holds a rating for `delayMs`. A rating that is already pending is committed first. */
  hold(item: PendingRating): void {
    if (this.pending) void this.commitPending()
    this.pending = item
    this.items.set(item.clientId, item)
    this.startTimer()
    this.changed()
  }

  /** Takes the pending rating back. Returns it, or null when nothing was pending. */
  undo(): PendingRating | null {
    const item = this.pending
    if (!item) return null
    this.stopTimer()
    this.pending = null
    this.items.delete(item.clientId)
    this.changed()
    return item
  }

  /** Commits the pending rating now and waits for everything that is on its way. */
  async flush(): Promise<void> {
    await this.commitPending()
    await Promise.all([...this.inflight.values()])
  }

  /** Re-sends ratings that failed earlier. */
  async retryFailed(): Promise<void> {
    const items = this.failed
    this.failed = []
    this.changed()
    await Promise.all(items.map((item) => this.send(item)))
  }

  /** Drops a failed rating the learner gave up on. */
  discardFailed(): void {
    for (const item of this.failed) this.items.delete(item.clientId)
    this.failed = []
    this.changed()
  }

  /** Sends ratings left in the store by a session that ended abruptly. Returns them. */
  async recover(): Promise<PendingRating[]> {
    const left = (this.store?.load() ?? []).filter((item) => !this.items.has(item.clientId))
    for (const item of left) this.items.set(item.clientId, item)
    await Promise.all(left.map((item) => this.send(item)))
    return left
  }

  dispose(): void {
    this.stopTimer()
  }

  private commitPending(): Promise<void> {
    const item = this.pending
    if (!item) return Promise.resolve()
    this.stopTimer()
    this.pending = null
    return this.send(item)
  }

  private send(item: PendingRating): Promise<void> {
    const existing = this.inflight.get(item.clientId)
    if (existing) return existing
    const run = this.commitFn(item).then(
      () => {
        this.inflight.delete(item.clientId)
        this.items.delete(item.clientId)
        this.changed()
      },
      () => {
        this.inflight.delete(item.clientId)
        this.failed = [...this.failed, item]
        this.changed()
      }
    )
    this.inflight.set(item.clientId, run)
    this.changed()
    return run
  }

  private startTimer() {
    this.stopTimer()
    this.timer = this.setTimer(() => {
      this.timer = null
      void this.commitPending()
    }, this.delayMs)
  }

  private stopTimer() {
    if (this.timer != null) this.clearTimer(this.timer)
    this.timer = null
  }

  private changed() {
    this.snapshot = { pending: this.pending, inflight: this.inflight.size, failed: this.failed }
    // Everything that is not confirmed yet survives a closed tab.
    this.store?.save([...this.items.values()])
    for (const listener of this.listeners) listener()
  }
}

const STORAGE_KEY = "sh.review.unsynced.v1"

/** localStorage-backed store; every call is guarded because storage can be blocked. */
export function createLocalUnsyncedStore(storage?: Storage): UnsyncedStore {
  const get = () => {
    try {
      return storage ?? (typeof window === "undefined" ? undefined : window.localStorage)
    } catch {
      return undefined
    }
  }
  return {
    load() {
      try {
        const raw = get()?.getItem(STORAGE_KEY)
        if (!raw) return []
        const parsed: unknown = JSON.parse(raw)
        return Array.isArray(parsed) ? parsed.filter(isPendingRating) : []
      } catch {
        return []
      }
    },
    save(items) {
      try {
        const s = get()
        if (!s) return
        if (items.length === 0) s.removeItem(STORAGE_KEY)
        else s.setItem(STORAGE_KEY, JSON.stringify(items))
      } catch {
        // storage full or blocked: the session still works, only crash recovery is lost
      }
    },
  }
}

function isPendingRating(value: unknown): value is PendingRating {
  if (typeof value !== "object" || value === null) return false
  const v = value as Record<string, unknown>
  return (
    typeof v.cardId === "string" &&
    typeof v.clientId === "string" &&
    typeof v.reviewedAt === "string" &&
    (v.rating === 1 || v.rating === 2 || v.rating === 3 || v.rating === 4)
  )
}
