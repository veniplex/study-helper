import { describe, expect, it } from "vitest"
import {
  MODULE_COLOR_KEYS,
  MODULE_ICON_KEYS,
  getModuleColorClasses,
  getModuleIcon,
  isModuleColorKey,
  moduleInitial,
} from "./module-visuals"

const PALETTE =
  /\b(?:slate|gray|zinc|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-\d{2,3}\b/

describe("module colour mapping", () => {
  it("maps every stored key to the same neutral treatment", () => {
    const neutral = getModuleColorClasses(null)
    for (const key of MODULE_COLOR_KEYS) {
      expect(getModuleColorClasses(key)).toEqual(neutral)
    }
  })

  it("also handles unknown keys and empty values", () => {
    const neutral = getModuleColorClasses("slate")
    expect(getModuleColorClasses("not-a-colour")).toEqual(neutral)
    expect(getModuleColorClasses(undefined)).toEqual(neutral)
    expect(getModuleColorClasses("")).toEqual(neutral)
  })

  it("uses no raw Tailwind palette classes", () => {
    for (const value of Object.values(getModuleColorClasses("red"))) {
      expect(value).not.toMatch(PALETTE)
    }
  })

  it("keeps recognising the legacy keys", () => {
    expect(MODULE_COLOR_KEYS).toHaveLength(21)
    expect(isModuleColorKey("emerald")).toBe(true)
    expect(isModuleColorKey("mauve")).toBe(false)
    expect(isModuleColorKey(null)).toBe(false)
  })
})

describe("module icon and initial", () => {
  it("falls back to a book for unknown icon keys", () => {
    expect(getModuleIcon("nope")).toBe(getModuleIcon(null))
    expect(MODULE_ICON_KEYS.length).toBeGreaterThan(10)
  })

  it("derives an upper-case initial", () => {
    expect(moduleInitial("  analysis 1")).toBe("A")
    expect(moduleInitial("Ökonomie")).toBe("Ö")
    expect(moduleInitial("")).toBe("")
    expect(moduleInitial(null)).toBe("")
  })
})
