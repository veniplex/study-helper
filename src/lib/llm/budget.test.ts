import { beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("server-only", () => ({}))
const usage = vi.hoisted(() => ({
  monthlyUsage: vi.fn(),
  dailyUsage: vi.fn(),
  jobUsage: vi.fn(),
}))
vi.mock("@/lib/ai/usage", () => usage)

import { checkBudgets, noteJobUsage, resetJobTally } from "./budget"

beforeEach(() => {
  resetJobTally()
  usage.monthlyUsage.mockResolvedValue({ used: 10, limit: 100 })
  usage.dailyUsage.mockResolvedValue({ used: 0, limit: 0 })
  usage.jobUsage.mockResolvedValue({ used: 0, limit: 0 })
})

describe("checkBudgets", () => {
  it("passes when everything is under its limit", async () => {
    expect(await checkBudgets({ userId: "u", jobId: "j" })).toBeNull()
  })

  it("trips the monthly cap", async () => {
    usage.monthlyUsage.mockResolvedValue({ used: 100, limit: 100 })
    expect(await checkBudgets({ userId: "u" })).toMatchObject({ kind: "budget_exceeded", scope: "monthly" })
  })

  it("monthly limit 0 means unlimited", async () => {
    usage.monthlyUsage.mockResolvedValue({ used: 0, limit: 0 })
    expect(await checkBudgets({ userId: "u" })).toBeNull()
  })

  it("trips the daily budget", async () => {
    usage.dailyUsage.mockResolvedValue({ used: 50, limit: 40 })
    expect(await checkBudgets({ userId: "u" })).toMatchObject({ kind: "budget_exceeded", scope: "daily" })
  })

  it("trips the per-job cap from the ledger", async () => {
    usage.jobUsage.mockResolvedValue({ used: 500, limit: 500 })
    expect(await checkBudgets({ userId: "u", jobId: "j" })).toMatchObject({ kind: "budget_exceeded", scope: "job" })
    // another job is unaffected only if the ledger says so; no jobId skips the check
    expect(await checkBudgets({ userId: "u" })).toBeNull()
  })

  it("trips the per-job cap from the in-process tally before the ledger is flushed", async () => {
    usage.jobUsage.mockResolvedValue({ used: 0, limit: 100 })
    expect(await checkBudgets({ userId: "u", jobId: "j" })).toBeNull()
    noteJobUsage("j", 60)
    noteJobUsage("j", 60)
    expect(await checkBudgets({ userId: "u", jobId: "j" })).toMatchObject({ scope: "job" })
    expect(await checkBudgets({ userId: "u", jobId: "other" })).toBeNull()
  })
})
