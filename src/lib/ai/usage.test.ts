import { beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("server-only", () => ({}))
const mocks = vi.hoisted(() => ({
  getSetting: vi.fn(),
  rows: [] as unknown[],
  jobRow: undefined as unknown,
}))
vi.mock("@/lib/settings", () => ({
  DEFAULT_MONTHLY_TOKEN_LIMIT: 5_000_000,
  getSetting: mocks.getSetting,
}))
vi.mock("@/db", () => ({
  db: {
    select: () => ({ from: () => ({ where: async () => mocks.rows }) }),
    query: { aiJob: { findFirst: async () => mocks.jobRow } },
    insert: () => ({ values: async () => undefined }),
  },
}))
vi.mock("@/lib/rate-limit", () => ({ checkRateLimit: () => true }))

import { assertWithinLimit, dailyUsage, getMonthlyLimit, isOverLimit, jobUsage, monthlyUsage } from "./usage"

beforeEach(() => {
  mocks.getSetting.mockReset()
  mocks.rows = [{ total: 3_000_000, totalOut: 2_500_000 }]
  mocks.jobRow = undefined
})

describe("monthly cap fails closed", () => {
  it("a missing/unparseable ai setting applies the default cap, not unlimited", async () => {
    mocks.getSetting.mockResolvedValue(null)
    expect(await getMonthlyLimit()).toBe(5_000_000)
    expect(await isOverLimit("u")).toBe(true) // 5.5M used >= default 5M
    await expect(assertWithinLimit("u")).rejects.toBeTruthy()
  })

  it("an explicit 0 still means unlimited", async () => {
    mocks.getSetting.mockResolvedValue({ monthlyTokenLimitPerUser: 0 })
    expect(await monthlyUsage("u")).toEqual({ used: 0, limit: 0 })
    expect(await isOverLimit("u")).toBe(false)
  })

  it("uses the configured limit", async () => {
    mocks.getSetting.mockResolvedValue({ monthlyTokenLimitPerUser: 6_000_000 })
    expect(await monthlyUsage("u")).toEqual({ used: 5_500_000, limit: 6_000_000 })
    expect(await isOverLimit("u")).toBe(false)
  })
})

describe("daily and job usage", () => {
  it("daily budget is off by default", async () => {
    mocks.getSetting.mockResolvedValue({ monthlyTokenLimitPerUser: 1 })
    expect(await dailyUsage("u")).toEqual({ used: 0, limit: 0 })
  })

  it("reports the daily total against the budget", async () => {
    mocks.getSetting.mockResolvedValue({ dailyTokenLimitPerUser: 1000 })
    mocks.rows = [{ total: 400, totalOut: 100 }]
    expect(await dailyUsage("u")).toEqual({ used: 500, limit: 1000 })
  })

  it("reads job usage from ai_job.usage", async () => {
    mocks.getSetting.mockResolvedValue({ jobTokenLimit: 1000 })
    mocks.jobRow = { usage: { inputTokens: 300, outputTokens: 200, calls: 2 } }
    expect(await jobUsage("j")).toEqual({ used: 500, limit: 1000 })
    mocks.jobRow = undefined
    expect(await jobUsage("missing")).toEqual({ used: 0, limit: 1000 })
  })
})
