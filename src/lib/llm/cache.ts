import { createHash } from "node:crypto"
import type { LlmUsage } from "./types"

/**
 * Gateway response cache (spec 8.3: "hash of function, prompt version, model and
 * input"). No suitable database table exists (`grading.cache_key` stores one
 * kind of result, not generic responses), so the default store is an in-memory
 * LRU per process. {@link setLlmCacheStore} plugs in a persistent store later
 * without touching callers.
 */

export type CacheEntry = {
  json?: unknown
  text?: string
  usage: LlmUsage
  model: string
  promptVersion?: string
  storedAt: number
}

export interface LlmCacheStore {
  get(key: string): Promise<CacheEntry | undefined> | CacheEntry | undefined
  set(key: string, entry: CacheEntry): Promise<void> | void
  delete?(key: string): Promise<void> | void
  clear?(): Promise<void> | void
}

export function createLruCache(opts: { maxEntries?: number; ttlMs?: number } = {}): LlmCacheStore {
  const maxEntries = opts.maxEntries ?? 500
  const ttlMs = opts.ttlMs ?? 24 * 60 * 60_000
  const map = new Map<string, CacheEntry>()
  return {
    get(key) {
      const hit = map.get(key)
      if (!hit) return undefined
      if (Date.now() - hit.storedAt > ttlMs) {
        map.delete(key)
        return undefined
      }
      // refresh recency
      map.delete(key)
      map.set(key, hit)
      return hit
    },
    set(key, entry) {
      map.delete(key)
      map.set(key, entry)
      while (map.size > maxEntries) {
        const oldest = map.keys().next().value
        if (oldest === undefined) break
        map.delete(oldest)
      }
    },
    delete(key) {
      map.delete(key)
    },
    clear() {
      map.clear()
    },
  }
}

const globalForCache = globalThis as unknown as { llmCacheStore?: LlmCacheStore }
let store: LlmCacheStore = (globalForCache.llmCacheStore ??= createLruCache())

export function getLlmCacheStore(): LlmCacheStore {
  return store
}

/** Replaces the cache store (e.g. a database-backed one). */
export function setLlmCacheStore(next: LlmCacheStore): void {
  store = next
}

// ---- Keys -------------------------------------------------------------------

/**
 * Normalises input for hashing: strings are NFC-normalised, trimmed and have
 * whitespace runs collapsed; object keys are sorted; undefined is dropped. So
 * cosmetic differences never cause a miss, and key order never matters.
 */
export function normalizeForKey(value: unknown): unknown {
  if (typeof value === "string") return value.normalize("NFC").replace(/\s+/g, " ").trim()
  if (Array.isArray(value)) return value.map(normalizeForKey)
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {}
    for (const key of Object.keys(value).sort()) {
      const v = (value as Record<string, unknown>)[key]
      if (v !== undefined) out[key] = normalizeForKey(v)
    }
    return out
  }
  return value
}

export function cacheKey(parts: {
  functionId: string
  promptVersion?: string
  model: string
  input: unknown
}): string {
  const payload = JSON.stringify([
    parts.functionId,
    parts.promptVersion ?? "",
    parts.model,
    normalizeForKey(parts.input),
  ])
  return createHash("sha256").update(payload).digest("hex")
}

/**
 * Cache key of a grading call: rubric + answer (+ anything else that changes the
 * verdict, e.g. terminology strictness or the cited chunk ids). Temperature-0
 * grading of the same answer against the same rubric hits the cache, and
 * the result can double as `grading.cache_key`.
 */
export function gradingCacheKey(parts: {
  functionId?: string
  promptVersion?: string
  model: string
  rubric: unknown
  answer: string
  extra?: unknown
}): string {
  return cacheKey({
    functionId: parts.functionId ?? "F13",
    promptVersion: parts.promptVersion,
    model: parts.model,
    input: { rubric: parts.rubric, answer: parts.answer, extra: parts.extra },
  })
}
