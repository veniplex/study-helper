import { describe, expect, it } from "vitest"
import { navItems, visibleNavItems } from "./nav"

const owner = (path: string) => navItems.find((i) => i.match(path))?.key ?? null

describe("navigation", () => {
  it("has five destinations in order", () => {
    expect(navItems.map((i) => i.key)).toEqual(["today", "courses", "plan", "insights", "ask"])
  })

  it("hides Ask without an AI model", () => {
    expect(visibleNavItems(false).map((i) => i.key)).not.toContain("ask")
    expect(visibleNavItems(true).map((i) => i.key)).toContain("ask")
  })

  it.each([
    ["/", "today"],
    ["/courses", "courses"],
    ["/studies/p1/m1", "courses"],
    ["/studies/p1/m1/decks", "courses"],
    ["/plan", "plan"],
    ["/plan/s1", "plan"],
    ["/calendar", "plan"],
    ["/insights", "insights"],
    ["/ai", "ask"],
    ["/ai/c1", "ask"],
    ["/studies", null],
    ["/studies/p1/settings", null],
    ["/settings", null],
    ["/thesis", null],
  ])("%s belongs to %s", (path, key) => {
    expect(owner(path)).toBe(key)
  })
})
