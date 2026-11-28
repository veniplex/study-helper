import { describe, expect, it, vi } from "vitest"

vi.mock("server-only", () => ({}))

import { fitChunks } from "./context"

const chunk = (id: string, chars: number) => ({ id, text: "x".repeat(chars) })

describe("fitChunks", () => {
  it("keeps chunks in relevance order until the budget is full", () => {
    // 1000 tokens of context, 200 reserved, safety 1 -> 800 tokens = 3200 chars
    const r = fitChunks([chunk("a", 1600), chunk("b", 1600), chunk("c", 400)], {
      contextTokens: 1000,
      reserveTokens: 200,
      safety: 1,
    })
    expect(r.chunks.map((c) => c.id)).toEqual(["a", "b"])
    expect(r.dropped.map((c) => c.id)).toEqual(["c"])
    expect(r.usedTokens).toBe(800)
    expect(r.truncated).toBe(false)
  })

  it("stops at the first miss instead of skipping to less relevant chunks", () => {
    const r = fitChunks([chunk("a", 2000), chunk("b", 4000), chunk("c", 40)], {
      contextTokens: 1000,
      reserveTokens: 200,
      safety: 1,
    })
    expect(r.chunks.map((c) => c.id)).toEqual(["a"])
    expect(r.dropped.map((c) => c.id)).toEqual(["b", "c"])
  })

  it("truncates the first chunk when even it does not fit", () => {
    const r = fitChunks([chunk("a", 100_000), chunk("b", 10)], {
      contextTokens: 1000,
      reserveTokens: 200,
      safety: 1,
    })
    expect(r.truncated).toBe(true)
    expect(r.chunks).toHaveLength(1)
    expect(r.chunks[0]!.text.length).toBe(3200)
    expect(r.dropped.map((c) => c.id)).toEqual(["b"])
  })

  it("returns nothing when the reserve exceeds the window", () => {
    const r = fitChunks([chunk("a", 10)], { contextTokens: 100, reserveTokens: 500 })
    expect(r.chunks).toEqual([])
    expect(r.dropped).toHaveLength(1)
  })

  it("applies a default safety margin", () => {
    const r = fitChunks([chunk("a", 3200)], { contextTokens: 1000, reserveTokens: 200 })
    expect(r.truncated).toBe(true)
    expect(r.chunks[0]!.text.length).toBe(2880)
  })
})
