import { describe, expect, it } from "vitest"
import { isKnownModelRef, isSmallModelMode, resolveTierRef } from "./tier-resolution"

const providers = [
  { id: "a", type: "anthropic" as const, name: "A", models: ["big", "mid"] },
  { id: "o", type: "ollama" as const, name: "O", models: ["tiny"] },
]
const implicit = { ref: "a:big", explicit: false }

describe("resolveTierRef", () => {
  it("1.x setting (one model, no tiers): both tiers resolve to today's model", () => {
    const ai = { providers: [providers[0]!], defaultModel: "a:big" }
    for (const tier of ["S", "L"] as const) {
      expect(resolveTierRef(ai, tier, { ref: "a:big", explicit: true })).toEqual({ ref: "a:big", source: "legacy" })
    }
  })

  it("1.x setting without an explicit default falls back to the first model", () => {
    const ai = { providers: [providers[0]!] }
    expect(resolveTierRef(ai, "L", implicit)).toEqual({ ref: "a:big", source: "fallback" })
  })

  it("keeps the user's preferred model when no tier is mapped", () => {
    const ai = { providers, defaultModel: "a:big" }
    expect(resolveTierRef(ai, "L", { ref: "a:mid", explicit: true })).toEqual({ ref: "a:mid", source: "legacy" })
  })

  it("an explicit tier mapping outranks the user's preferred model", () => {
    const ai = { providers, tiers: { S: "o:tiny", L: "a:big" } }
    expect(resolveTierRef(ai, "S", { ref: "a:mid", explicit: true })).toEqual({ ref: "o:tiny", source: "tier" })
    expect(resolveTierRef(ai, "L", { ref: "a:mid", explicit: true })).toEqual({ ref: "a:big", source: "tier" })
  })

  it("only S configured: L falls back to S (small-model mode)", () => {
    const ai = { providers, tiers: { S: "o:tiny" } }
    expect(resolveTierRef(ai, "L", implicit)).toEqual({ ref: "o:tiny", source: "other-tier" })
  })

  it("only L configured: S uses L", () => {
    const ai = { providers, tiers: { L: "a:big" } }
    expect(resolveTierRef(ai, "S", implicit)).toEqual({ ref: "a:big", source: "other-tier" })
  })

  it("ignores a dangling tier ref", () => {
    const ai = { providers, tiers: { S: "gone:model" }, defaultModel: "a:big" }
    expect(resolveTierRef(ai, "S", { ref: "a:big", explicit: true })?.ref).toBe("a:big")
  })

  it("returns null when nothing is configured", () => {
    expect(resolveTierRef(null, "S", { ref: null, explicit: false })).toBeNull()
    expect(resolveTierRef({ providers: [] }, "L", { ref: null, explicit: false })).toBeNull()
  })
})

describe("isSmallModelMode", () => {
  it("is true only when S is the sole configured model choice", () => {
    expect(isSmallModelMode({ providers, tiers: { S: "o:tiny" } })).toBe(true)
    expect(isSmallModelMode({ providers, tiers: { S: "o:tiny", L: "a:big" } })).toBe(false)
    expect(isSmallModelMode({ providers, tiers: { S: "o:tiny" }, defaultModel: "a:big" })).toBe(false)
    expect(isSmallModelMode({ providers, tiers: {} })).toBe(false)
    expect(isSmallModelMode(null)).toBe(false)
  })
})

describe("isKnownModelRef", () => {
  it("requires a configured provider that lists the model", () => {
    expect(isKnownModelRef(providers, "a:big")).toBe(true)
    expect(isKnownModelRef(providers, "a:nope")).toBe(false)
    expect(isKnownModelRef(providers, "x:big")).toBe(false)
    expect(isKnownModelRef(providers, "nocolon")).toBe(false)
    expect(isKnownModelRef(providers, undefined)).toBe(false)
  })
})
