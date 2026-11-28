import { describe, expect, it } from "vitest"
import { BLOCK_TYPES } from "../limits"
import { walkBlocks } from "../blocks"
import { GOLDEN_UNITS } from "./index"
import { validateUnit } from "../validate"

describe("golden examples", () => {
  for (const { name, unit } of GOLDEN_UNITS) {
    it(`${name} validates with zero issues`, () => {
      const r = validateUnit(JSON.parse(JSON.stringify(unit)))
      expect(r.issues).toEqual([])
    })
  }

  it("uses every one of the 28 block types", () => {
    const used = new Set<string>()
    for (const { unit } of GOLDEN_UNITS) for (const l of walkBlocks(unit)) used.add(l.block.type)
    expect(BLOCK_TYPES).toHaveLength(28)
    expect(BLOCK_TYPES.filter((t) => !used.has(t))).toEqual([])
  })

  it("covers at least five different patterns and at least four fields", () => {
    expect(new Set(GOLDEN_UNITS.map((g) => g.unit.pattern)).size).toBeGreaterThanOrEqual(5)
    expect(new Set(GOLDEN_UNITS.map((g) => g.field)).size).toBeGreaterThanOrEqual(5)
  })

  it("has unique unit ids", () => {
    expect(new Set(GOLDEN_UNITS.map((g) => g.unit.id)).size).toBe(GOLDEN_UNITS.length)
  })
})
