import { describe, expect, it } from "vitest"
import { cacheKey, createLruCache, gradingCacheKey, normalizeForKey } from "./cache"

const entry = (n: number) => ({ text: String(n), usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0, calls: 0 }, model: "m", storedAt: Date.now() })

describe("cache keys", () => {
  const parts = { functionId: "F13", promptVersion: "2", model: "a:b", input: { a: 1, b: "x  y" } }

  it("is stable across key order and cosmetic whitespace", () => {
    const k = cacheKey(parts)
    expect(cacheKey({ ...parts, input: { b: " x y\n", a: 1 } })).toBe(k)
    expect(k).toMatch(/^[0-9a-f]{64}$/)
  })

  it("changes with function, version, model and input", () => {
    const k = cacheKey(parts)
    expect(cacheKey({ ...parts, functionId: "F14" })).not.toBe(k)
    expect(cacheKey({ ...parts, promptVersion: "3" })).not.toBe(k)
    expect(cacheKey({ ...parts, model: "a:c" })).not.toBe(k)
    expect(cacheKey({ ...parts, input: { a: 2, b: "x y" } })).not.toBe(k)
  })

  it("normalises recursively and drops undefined", () => {
    expect(normalizeForKey({ z: [" a ", { y: undefined, x: "b  c" }] })).toEqual({ z: ["a", { x: "b c" }] })
  })

  it("grading key depends on rubric and answer, not on call details", () => {
    const g = { model: "a:b", promptVersion: "1", rubric: [{ id: "c1", text: "Names X" }], answer: "X is a thing" }
    const k = gradingCacheKey(g)
    expect(gradingCacheKey({ ...g, answer: "X  is a thing " })).toBe(k)
    expect(gradingCacheKey({ ...g, answer: "Y" })).not.toBe(k)
    expect(gradingCacheKey({ ...g, rubric: [{ id: "c1", text: "Names Z" }] })).not.toBe(k)
  })
})

describe("LRU store", () => {
  it("evicts the least recently used entry", async () => {
    const s = createLruCache({ maxEntries: 2 })
    await s.set("a", entry(1))
    await s.set("b", entry(2))
    await s.get("a") // refresh a
    await s.set("c", entry(3))
    expect(await s.get("b")).toBeUndefined()
    expect(await s.get("a")).toBeDefined()
    expect(await s.get("c")).toBeDefined()
  })

  it("expires entries after the ttl", async () => {
    const s = createLruCache({ ttlMs: 10 })
    await s.set("a", { ...entry(1), storedAt: Date.now() - 1000 })
    expect(await s.get("a")).toBeUndefined()
  })
})
