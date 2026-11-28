import { beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("server-only", () => ({}))
vi.mock("./usage", () => ({ logUsage: vi.fn(async () => undefined) }))
vi.mock("@/lib/audit", () => ({ logAudit: vi.fn(async () => undefined) }))

import { logAudit } from "@/lib/audit"
import { runAi, usageFromError } from "./run"
import { logUsage } from "./usage"

const ctx = { userId: "u", model: "p:m", feature: "quiz" }

beforeEach(() => vi.clearAllMocks())

describe("runAi", () => {
  it("logs a successful call with latency and status", async () => {
    const r = await runAi(ctx, async () => ({ usage: { inputTokens: 3, outputTokens: 4 } }))
    expect(r.aiUsage).toEqual({ inputTokens: 3, outputTokens: 4, totalTokens: 7 })
    expect(logUsage).toHaveBeenCalledWith("u", "p:m", "quiz", { inputTokens: 3, outputTokens: 4 })
    expect(vi.mocked(logAudit).mock.calls[0]![0].after).toMatchObject({ status: "ok", feature: "quiz" })
  })

  it("counts a failed call that consumed tokens, then rethrows", async () => {
    const failure = Object.assign(new Error("schema mismatch"), { usage: { inputTokens: 50, outputTokens: 20 } })
    await expect(runAi(ctx, async () => Promise.reject(failure))).rejects.toBe(failure)
    expect(logUsage).toHaveBeenCalledWith("u", "p:m", "quiz", { inputTokens: 50, outputTokens: 20 })
    expect(vi.mocked(logAudit).mock.calls[0]![0].after).toMatchObject({ status: "error", totalTokens: 70 })
  })

  it("finds usage on the last attempt of a retry error and on causes", () => {
    expect(usageFromError({ lastError: { usage: { inputTokens: 5, outputTokens: 5 } } })?.totalTokens).toBe(10)
    expect(usageFromError({ cause: { usage: { promptTokens: 2, completionTokens: 1 } } })?.totalTokens).toBe(3)
  })

  it("logs nothing for failures that never reached the model", async () => {
    await expect(runAi(ctx, async () => Promise.reject(new Error("401")))).rejects.toThrow("401")
    expect(logUsage).not.toHaveBeenCalled()
    expect(usageFromError(new Error("x"))).toBeNull()
    expect(usageFromError({ usage: { inputTokens: 0, outputTokens: 0 } })).toBeNull()
  })

  it("never lets logging failures break the call", async () => {
    vi.mocked(logUsage).mockRejectedValueOnce(new Error("db down"))
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined)
    await expect(runAi(ctx, async () => ({ usage: { inputTokens: 1, outputTokens: 1 } }))).resolves.toBeTruthy()
    spy.mockRestore()
  })
})
