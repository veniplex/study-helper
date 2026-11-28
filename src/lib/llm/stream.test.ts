import { beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("server-only", () => ({}))
vi.mock("@/lib/ai/usage", () => ({ logUsage: vi.fn(async () => undefined) }))
vi.mock("@/lib/audit", () => ({ logAudit: vi.fn(async () => undefined) }))
vi.mock("./tiers", () => ({ resolveTierModel: vi.fn() }))
vi.mock("./budget", () => ({ checkBudgets: vi.fn(async () => null), noteJobUsage: vi.fn() }))
vi.mock("./provider", () => ({ callStream: vi.fn() }))

import { logUsage } from "@/lib/ai/usage"
import { checkBudgets } from "./budget"
import * as provider from "./provider"
import { estimateInputTokens, stream } from "./stream"
import { resolveTierModel } from "./tiers"

const callStream = vi.mocked(provider.callStream)
const base = {
  functionId: "F17" as const,
  tier: "L" as const,
  system: "sys prompt",
  messages: [{ role: "user" as const, content: "hello there" }],
  userId: "u1",
}
const handle = { toUIMessageStream: vi.fn(), consumeStream: vi.fn(async () => undefined) }

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(resolveTierModel).mockResolvedValue({ ref: "p:big", source: "tier" })
  vi.mocked(checkBudgets).mockResolvedValue(null)
  callStream.mockImplementation(async () => handle as never)
})

describe("stream", () => {
  it("returns typed errors without calling the provider: no model, over budget", async () => {
    vi.mocked(resolveTierModel).mockResolvedValueOnce(null)
    expect(await stream(base)).toMatchObject({ ok: false, error: { kind: "unavailable", reason: "no_model" } })
    vi.mocked(checkBudgets).mockResolvedValueOnce({ kind: "budget_exceeded", scope: "monthly", message: "used up" })
    expect(await stream(base)).toMatchObject({ ok: false, error: { kind: "budget_exceeded" } })
    expect(callStream).not.toHaveBeenCalled()
  })

  it("uses the modelRef override and the tier model otherwise", async () => {
    await stream(base)
    expect(callStream.mock.calls[0]![0].ref).toBe("p:big")
    await stream({ ...base, modelRef: "p:picked" })
    expect(callStream.mock.calls[1]![0].ref).toBe("p:picked")
  })

  it("counts the provider usage on finish, once", async () => {
    const settled = vi.fn()
    await stream({ ...base, onSettled: settled })
    const args = callStream.mock.calls[0]![0]
    args.onFinish({ inputTokens: 100, outputTokens: 40 })
    args.onFinish({ inputTokens: 999, outputTokens: 999 })
    await vi.waitFor(() => expect(settled).toHaveBeenCalledTimes(1))
    expect(logUsage).toHaveBeenCalledTimes(1)
    expect(logUsage).toHaveBeenCalledWith("u1", "p:big", "chat", { inputTokens: 100, outputTokens: 40 })
    expect(settled.mock.calls[0]![0]).toMatchObject({ status: "finish", estimated: false })
  })

  it("counts an aborted stream: finished steps, else an estimate of the prompt", async () => {
    const settled = vi.fn()
    await stream({ ...base, onSettled: settled })
    callStream.mock.calls[0]![0].onAbort({ inputTokens: 30, outputTokens: 5 })
    await vi.waitFor(() => expect(settled).toHaveBeenCalledTimes(1))
    expect(settled.mock.calls[0]![0]).toMatchObject({ status: "abort", usage: { totalTokens: 35 }, estimated: false })

    const settled2 = vi.fn()
    await stream({ ...base, onSettled: settled2 })
    callStream.mock.calls[1]![0].onAbort({ inputTokens: 0, outputTokens: 0 })
    await vi.waitFor(() => expect(settled2).toHaveBeenCalledTimes(1))
    const est = estimateInputTokens(base.system, base.messages)
    expect(est).toBeGreaterThan(0)
    expect(settled2.mock.calls[0]![0]).toMatchObject({ status: "abort", estimated: true, usage: { inputTokens: est } })
    expect(logUsage).toHaveBeenLastCalledWith("u1", "p:big", "chat", { inputTokens: est, outputTokens: 0 })
  })

  it("counts a failed stream and a failure to start", async () => {
    const settled = vi.fn()
    await stream({ ...base, onSettled: settled })
    callStream.mock.calls[0]![0].onError(new Error("boom"))
    await vi.waitFor(() => expect(settled).toHaveBeenCalledTimes(1))
    expect(settled.mock.calls[0]![0]).toMatchObject({ status: "error", estimated: true })

    callStream.mockRejectedValueOnce(new Error("429 rate limit"))
    const r = await stream(base)
    expect(r).toMatchObject({ ok: false })
    expect(logUsage).toHaveBeenCalledTimes(2)
  })
})
