import { describe, expect, it, vi } from "vitest"
import { isNetworkError, isRetryable } from "./outbox"

describe("isNetworkError", () => {
  it("matches fetch-shaped network failures", () => {
    expect(isNetworkError(new TypeError("Failed to fetch"))).toBe(true)
    expect(isNetworkError(new TypeError("fetch failed"))).toBe(true)
    expect(isNetworkError(new Error("NetworkError when attempting to fetch resource."))).toBe(true)
    expect(isNetworkError(new TypeError("Load failed"))).toBe(true)
  })

  it("does not classify ordinary client bugs as offline", () => {
    expect(isNetworkError(new TypeError("Cannot read properties of undefined"))).toBe(false)
    expect(isNetworkError(new Error("Not found"))).toBe(false)
    expect(isNetworkError("boom")).toBe(false)
  })

  it("treats an offline browser as a network error regardless of message", () => {
    const spy = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false)
    expect(isNetworkError(new Error("anything"))).toBe(true)
    spy.mockRestore()
  })
})

describe("isRetryable", () => {
  /** Shape of the error a server action rejects with after redirect("/login"). */
  function redirectError(digest = "NEXT_REDIRECT;push;/login;307;") {
    return Object.assign(new Error("NEXT_REDIRECT"), { digest })
  }

  it("keeps entries queued when the session expired mid-replay", () => {
    // Regression: an expired session redirects to /login, which is not a
    // network error — treating it as permanent discarded every queued review.
    expect(isRetryable(redirectError())).toBe(true)
    expect(isNetworkError(redirectError())).toBe(false)
  })

  it("covers network failures too", () => {
    expect(isRetryable(new TypeError("Failed to fetch"))).toBe(true)
  })

  it("does not retry genuinely permanent failures", () => {
    expect(isRetryable(new Error("ERR:GENERIC"))).toBe(false)
    expect(isRetryable(new Error("Not found"))).toBe(false)
    expect(isRetryable(Object.assign(new Error("x"), { digest: 12345 }))).toBe(false)
    expect(isRetryable(null)).toBe(false)
  })
})

describe("review-card entries (versioned)", () => {
  it("upgrades a v1 entry: reviewedAt from the queue time, a fresh client id", async () => {
    const { toReviewPayloadV2 } = await import("./outbox")
    const queuedAt = Date.parse("2026-11-20T08:15:00Z")
    const v2 = toReviewPayloadV2({ cardId: "c1", rating: 3 }, queuedAt)
    expect(v2).toMatchObject({ v: 2, cardId: "c1", rating: 3, reviewedAt: "2026-11-20T08:15:00.000Z" })
    expect(v2.clientId).toMatch(/^[0-9a-f-]{36}$/)
  })

  it("keeps v2 fields as they are", async () => {
    const { toReviewPayloadV2 } = await import("./outbox")
    const p = { v: 2, cardId: "c1", rating: 1, reviewedAt: "2026-11-01T10:00:00.000Z", clientId: "11111111-1111-4111-8111-111111111111" }
    expect(toReviewPayloadV2(p, Date.now())).toEqual(p)
  })

  it("builds reviewCard arguments for old and new entries", async () => {
    const { reviewCardReplayArgs } = await import("./outbox")
    expect(reviewCardReplayArgs({ cardId: "c1", rating: 2 })).toEqual(["c1", 2, {}])
    expect(
      reviewCardReplayArgs({ v: 2, cardId: "c1", rating: 2, reviewedAt: "2026-11-01T10:00:00.000Z", clientId: "x" })
    ).toEqual(["c1", 2, { reviewedAt: "2026-11-01T10:00:00.000Z", clientId: "x" }])
  })
})
