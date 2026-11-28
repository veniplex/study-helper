import { describe, expect, it } from "vitest"
import { isFocusedRoute } from "./focus-routes"

describe("isFocusedRoute", () => {
  it.each([
    "/study/due",
    "/studies/p1/m1/decks/d1/study",
    "/studies/p1/m1/quizzes/q1/run",
    "/session/abc",
    "/mock-exam/abc",
  ])("hides the chrome on %s", (path) => {
    expect(isFocusedRoute(path)).toBe(true)
  })

  it.each([
    "/",
    "/courses",
    "/plan",
    "/studies",
    "/studies/p1/m1",
    "/studies/p1/m1/decks",
    "/studies/p1/m1/decks/d1",
    "/studies/p1/m1/quizzes",
    "/studies/p1/m1/quizzes/q1",
    "/studies/p1/m1/topics",
    "/studies/p1/m1/topics/t1",
    "/materials/m1",
    "/studies/p1/m1/materials",
    "/ai/c1",
    "/settings",
  ])("keeps the chrome on %s", (path) => {
    expect(isFocusedRoute(path)).toBe(false)
  })
})
