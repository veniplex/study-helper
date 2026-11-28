import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
  createLocalUnsyncedStore,
  RatingCommitQueue,
  type PendingRating,
  type UnsyncedStore,
} from "./pending-ratings"

const rating = (n: number, r: PendingRating["rating"] = 3): PendingRating => ({
  cardId: `card-${n}`,
  rating: r,
  clientId: `00000000-0000-4000-8000-00000000000${n}`,
  reviewedAt: "2026-01-01T10:00:00.000Z",
  confidence: null,
})

function memoryStore(initial: PendingRating[] = []): UnsyncedStore & { items: PendingRating[] } {
  const store = {
    items: initial,
    load: () => store.items,
    save: (items: PendingRating[]) => {
      store.items = items
    },
  }
  return store
}

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

describe("RatingCommitQueue", () => {
  it("holds a rating until the delay has passed", async () => {
    const commit = vi.fn().mockResolvedValue(undefined)
    const q = new RatingCommitQueue({ commit, delayMs: 8000 })
    q.hold(rating(1))
    await vi.advanceTimersByTimeAsync(7999)
    expect(commit).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(commit).toHaveBeenCalledTimes(1)
    expect(q.getSnapshot().pending).toBeNull()
  })

  it("commits the previous rating when the next card is rated", () => {
    const commit = vi.fn().mockResolvedValue(undefined)
    const q = new RatingCommitQueue({ commit })
    q.hold(rating(1))
    q.hold(rating(2))
    expect(commit).toHaveBeenCalledTimes(1)
    expect(commit.mock.calls[0]![0].cardId).toBe("card-1")
    expect(q.getSnapshot().pending?.cardId).toBe("card-2")
  })

  it("undo discards the pending rating and never sends it", async () => {
    const commit = vi.fn().mockResolvedValue(undefined)
    const store = memoryStore()
    const q = new RatingCommitQueue({ commit, store })
    q.hold(rating(1))
    expect(store.items).toHaveLength(1)
    expect(q.undo()?.cardId).toBe("card-1")
    await vi.advanceTimersByTimeAsync(20000)
    expect(commit).not.toHaveBeenCalled()
    expect(store.items).toHaveLength(0)
    expect(q.undo()).toBeNull()
  })

  it("flush commits the pending rating immediately and waits for it", async () => {
    let resolve!: () => void
    const commit = vi.fn(() => new Promise<void>((r) => (resolve = r)))
    const q = new RatingCommitQueue({ commit })
    q.hold(rating(1))
    let done = false
    const flushed = q.flush().then(() => (done = true))
    await Promise.resolve()
    expect(commit).toHaveBeenCalledTimes(1)
    expect(done).toBe(false)
    resolve()
    await flushed
    expect(done).toBe(true)
    // the timer is gone: nothing is sent twice
    await vi.advanceTimersByTimeAsync(20000)
    expect(commit).toHaveBeenCalledTimes(1)
  })

  it("keeps a rating in the store until its commit succeeded", async () => {
    let resolve!: () => void
    const store = memoryStore()
    const q = new RatingCommitQueue({ commit: () => new Promise<void>((r) => (resolve = r)), store })
    q.hold(rating(1))
    void q.flush()
    await Promise.resolve()
    expect(store.items).toHaveLength(1)
    resolve()
    await vi.advanceTimersByTimeAsync(0)
    expect(store.items).toHaveLength(0)
  })

  it("keeps failed ratings, and retries them on demand", async () => {
    const commit = vi.fn().mockRejectedValueOnce(new Error("boom")).mockResolvedValue(undefined)
    const store = memoryStore()
    const q = new RatingCommitQueue({ commit, store })
    q.hold(rating(1))
    await q.flush()
    expect(q.getSnapshot().failed).toHaveLength(1)
    expect(store.items).toHaveLength(1)
    await q.retryFailed()
    expect(commit).toHaveBeenCalledTimes(2)
    expect(q.getSnapshot().failed).toHaveLength(0)
    expect(store.items).toHaveLength(0)
  })

  it("discardFailed forgets failed ratings", async () => {
    const store = memoryStore()
    const q = new RatingCommitQueue({ commit: () => Promise.reject(new Error("x")), store })
    q.hold(rating(1))
    await q.flush()
    q.discardFailed()
    expect(q.getSnapshot().failed).toHaveLength(0)
    expect(store.items).toHaveLength(0)
  })

  it("recover re-sends what a closed tab left behind, with the same client id", async () => {
    const commit = vi.fn().mockResolvedValue(undefined)
    const left = rating(7, 1)
    const store = memoryStore([left])
    const q = new RatingCommitQueue({ commit, store })
    const recovered = await q.recover()
    expect(recovered).toEqual([left])
    expect(commit).toHaveBeenCalledWith(left)
    expect(store.items).toHaveLength(0)
  })

  it("does not send a rating twice when it is both held and in the store", async () => {
    const commit = vi.fn().mockResolvedValue(undefined)
    const store = memoryStore()
    const q = new RatingCommitQueue({ commit, store })
    q.hold(rating(1))
    // same page, store still has the pending rating: recover must not touch it
    await q.recover()
    expect(commit).not.toHaveBeenCalled()
    await q.flush()
    expect(commit).toHaveBeenCalledTimes(1)
  })

  it("notifies subscribers on every change", () => {
    const q = new RatingCommitQueue({ commit: () => Promise.resolve() })
    const listener = vi.fn()
    q.subscribe(listener)
    q.hold(rating(1))
    q.undo()
    expect(listener).toHaveBeenCalledTimes(2)
  })
})

describe("createLocalUnsyncedStore", () => {
  function fakeStorage(): Storage {
    const data = new Map<string, string>()
    return {
      getItem: (k) => data.get(k) ?? null,
      setItem: (k, v) => void data.set(k, v),
      removeItem: (k) => void data.delete(k),
      clear: () => data.clear(),
      key: () => null,
      get length() {
        return data.size
      },
    }
  }

  it("round-trips and drops malformed entries", () => {
    const storage = fakeStorage()
    const store = createLocalUnsyncedStore(storage)
    store.save([rating(1)])
    expect(store.load()).toEqual([rating(1)])
    storage.setItem("sh.review.unsynced.v1", JSON.stringify([rating(1), { cardId: 5 }, null]))
    expect(store.load()).toEqual([rating(1)])
    storage.setItem("sh.review.unsynced.v1", "not json")
    expect(store.load()).toEqual([])
  })

  it("clears the key when nothing is left", () => {
    const storage = fakeStorage()
    const store = createLocalUnsyncedStore(storage)
    store.save([rating(1)])
    store.save([])
    expect(storage.getItem("sh.review.unsynced.v1")).toBeNull()
  })

  it("survives a storage that throws", () => {
    const broken = {
      getItem: () => {
        throw new Error("blocked")
      },
      setItem: () => {
        throw new Error("blocked")
      },
      removeItem: () => {
        throw new Error("blocked")
      },
    } as unknown as Storage
    const store = createLocalUnsyncedStore(broken)
    expect(() => store.save([rating(1)])).not.toThrow()
    expect(store.load()).toEqual([])
  })
})
