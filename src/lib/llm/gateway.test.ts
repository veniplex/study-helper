import { beforeEach, describe, expect, it, vi } from "vitest"
import { z } from "zod"

vi.mock("server-only", () => ({}))
vi.mock("@/lib/ai/usage", () => ({ logUsage: vi.fn(async () => undefined) }))
vi.mock("@/lib/audit", () => ({ logAudit: vi.fn(async () => undefined) }))
vi.mock("./tiers", () => ({ resolveTierModel: vi.fn() }))
vi.mock("./budget", () => ({ checkBudgets: vi.fn(async () => null), noteJobUsage: vi.fn() }))
vi.mock("./provider", () => ({
  callText: vi.fn(),
  callStructured: vi.fn(),
  callEmbed: vi.fn(),
  traitsForRef: vi.fn(),
  hasTranscriber: vi.fn(async () => false),
  hasSpeaker: vi.fn(async () => false),
  embeddingRef: vi.fn(async () => "p:embed"),
  resolveTranscriber: vi.fn(async () => null),
  resolveSpeaker: vi.fn(async () => null),
}))

import { logAudit } from "@/lib/audit"
import { logUsage } from "@/lib/ai/usage"
import { checkBudgets, noteJobUsage } from "./budget"
import { createLruCache, setLlmCacheStore } from "./cache"
import { capabilities, embed, generate, transcribe } from "./gateway"
import * as provider from "./provider"
import { resolveTierModel } from "./tiers"

const callText = vi.mocked(provider.callText)
const callStructured = vi.mocked(provider.callStructured)
const traits = vi.mocked(provider.traitsForRef)

const schema = z.object({ title: z.string(), n: z.number() })
const usage = (i: number, o: number) => ({ inputTokens: i, outputTokens: o, totalTokens: i + o })
const base = {
  functionId: "F04" as const,
  tier: "S" as const,
  system: "sys",
  messages: [{ role: "user" as const, content: "hello" }],
  userId: "u1",
  promptVersion: "1",
}

beforeEach(() => {
  vi.clearAllMocks()
  setLlmCacheStore(createLruCache())
  vi.mocked(resolveTierModel).mockResolvedValue({ ref: "p:small", source: "tier" })
  vi.mocked(checkBudgets).mockResolvedValue(null)
  traits.mockResolvedValue({ jsonSchema: true, vision: false, contextTokens: 8000 })
})

describe("generate: structured output", () => {
  it("returns validated JSON from native schema mode", async () => {
    callStructured.mockResolvedValue({ text: "", object: { title: "a", n: 1 }, usage: usage(10, 5) })
    const r = await generate({ ...base, schema })
    expect(r).toMatchObject({ ok: true, json: { title: "a", n: 1 }, cached: false, model: "p:small", promptVersion: "1" })
    if (r.ok) expect(r.usage).toEqual({ inputTokens: 10, outputTokens: 5, totalTokens: 15, calls: 1 })
    expect(callText).not.toHaveBeenCalled()
  })

  it("prompts for JSON when the model has no native schema mode", async () => {
    traits.mockResolvedValue({ jsonSchema: false, vision: false, contextTokens: 8000 })
    callText.mockResolvedValue({ text: '```json\n{"title":"a","n":2}\n```', usage: usage(10, 5) })
    const r = await generate({ ...base, schema })
    expect(r).toMatchObject({ ok: true, json: { title: "a", n: 2 } })
    expect(callStructured).not.toHaveBeenCalled()
    expect(callText.mock.calls[0]![0].system).toContain("JSON Schema")
  })

  it("accepts a plain JSON Schema object", async () => {
    traits.mockResolvedValue({ jsonSchema: false, vision: false, contextTokens: 8000 })
    callText.mockResolvedValue({ text: '{"title":"x"}', usage: usage(1, 1) })
    const r = await generate({
      ...base,
      schema: { type: "object", required: ["title"], properties: { title: { type: "string" } } },
    })
    expect(r).toMatchObject({ ok: true, json: { title: "x" } })
  })

  it("runs exactly one repair call that includes the validation errors", async () => {
    traits.mockResolvedValue({ jsonSchema: false, vision: false, contextTokens: 8000 })
    callText
      .mockResolvedValueOnce({ text: '{"title":"a","n":"not a number"}', usage: usage(10, 5) })
      .mockResolvedValueOnce({ text: '{"title":"a","n":3}', usage: usage(20, 5) })
    const r = await generate({ ...base, schema })
    expect(r).toMatchObject({ ok: true, json: { title: "a", n: 3 } })
    expect(callText).toHaveBeenCalledTimes(2)
    const repair = callText.mock.calls[1]![0]
    const last = repair.messages[repair.messages.length - 1]!
    expect(last.content).toContain("n:")
    expect(repair.messages.some((m) => m.role === "assistant")).toBe(true)
    if (r.ok) expect(r.usage).toMatchObject({ inputTokens: 30, outputTokens: 10, calls: 2 })
  })

  it("repairs after a native parse failure", async () => {
    callStructured.mockResolvedValue({ text: "garbage", parseFailed: true, usage: usage(7, 3) })
    callText.mockResolvedValue({ text: '{"title":"ok","n":1}', usage: usage(9, 3) })
    const r = await generate({ ...base, schema })
    expect(r).toMatchObject({ ok: true, json: { title: "ok", n: 1 } })
  })

  it("returns invalid_output (typed, no throw) after the repair fails too", async () => {
    traits.mockResolvedValue({ jsonSchema: false, vision: false, contextTokens: 8000 })
    callText.mockResolvedValue({ text: "not json at all", usage: usage(10, 5) })
    const r = await generate({ ...base, schema })
    expect(callText).toHaveBeenCalledTimes(2)
    expect(r.ok).toBe(false)
    if (!r.ok) {
      expect(r.error.kind).toBe("invalid_output")
      expect(r.error.issues?.length).toBeGreaterThan(0)
      expect(r.usage.calls).toBe(2)
      expect(r.usage.totalTokens).toBe(30)
    }
  })
})

describe("generate: typed failures", () => {
  it("is unavailable without a model", async () => {
    vi.mocked(resolveTierModel).mockResolvedValue(null)
    const r = await generate({ ...base, schema })
    expect(r).toMatchObject({ ok: false, error: { kind: "unavailable", reason: "no_model" } })
  })

  it("maps a 429 to rate_limited with the retry hint", async () => {
    callStructured.mockRejectedValue(
      Object.assign(new Error("slow down"), { statusCode: 429, responseHeaders: { "retry-after": "7" } })
    )
    const r = await generate({ ...base, schema })
    expect(r).toMatchObject({ ok: false, error: { kind: "rate_limited", retryAfterMs: 7000 } })
  })

  it("maps network/auth failures to unavailable", async () => {
    callText.mockRejectedValue(new Error("fetch failed"))
    const r = await generate({ ...base })
    expect(r).toMatchObject({ ok: false, error: { kind: "unavailable" } })
  })

  it("maps a content-filter finish to refused", async () => {
    callText.mockResolvedValue({ text: "", usage: usage(5, 0), finishReason: "content-filter" })
    const r = await generate({ ...base })
    expect(r).toMatchObject({ ok: false, error: { kind: "refused" } })
  })

  it("returns budget_exceeded without calling the model", async () => {
    vi.mocked(checkBudgets).mockResolvedValue({ kind: "budget_exceeded", scope: "daily", message: "x" })
    const r = await generate({ ...base, schema })
    expect(r).toMatchObject({ ok: false, error: { kind: "budget_exceeded", scope: "daily" } })
    expect(callStructured).not.toHaveBeenCalled()
  })

  it("refuses images for a model without vision", async () => {
    const r = await generate({ ...base, images: [{ data: "AAAA" }] })
    expect(r).toMatchObject({ ok: false, error: { kind: "unavailable", reason: "capability:vision" } })
  })
})

describe("generate: accounting", () => {
  it("logs function id and prompt version, never the prompt text", async () => {
    callText.mockResolvedValue({ text: "secret learner answer echo", usage: usage(10, 5) })
    await generate({ ...base, messages: [{ role: "user", content: "my private answer" }] })
    expect(logUsage).toHaveBeenCalledWith("u1", "p:small", "F04", { inputTokens: 10, outputTokens: 5 })
    const audit = vi.mocked(logAudit).mock.calls[0]![0]
    expect(audit.after).toMatchObject({ functionId: "F04", promptVersion: "1", model: "p:small", inputTokens: 10 })
    expect(JSON.stringify(audit)).not.toContain("my private answer")
  })

  it("counts tokens of a failed call when the error carries usage", async () => {
    callText.mockRejectedValue(Object.assign(new Error("cut"), { usage: usage(40, 60) }))
    const r = await generate({ ...base })
    expect(r.ok).toBe(false)
    expect(logUsage).toHaveBeenCalledWith("u1", "p:small", "F04", { inputTokens: 40, outputTokens: 60 })
    expect(r.usage.totalTokens).toBe(100)
    expect(noteJobUsage).toHaveBeenCalled()
  })

  it("does not log a call that failed before using tokens", async () => {
    callText.mockRejectedValue(new Error("ECONNREFUSED"))
    await generate({ ...base })
    expect(logUsage).not.toHaveBeenCalled()
  })

  it("notes job usage for the per-job cap", async () => {
    callText.mockResolvedValue({ text: "x", usage: usage(10, 5) })
    await generate({ ...base, jobId: "job1" })
    expect(noteJobUsage).toHaveBeenCalledWith("job1", 15)
  })
})

describe("generate: cache", () => {
  const ok = () => callStructured.mockResolvedValue({ text: "", object: { title: "a", n: 1 }, usage: usage(10, 5) })

  it("hits on the second identical call and costs nothing", async () => {
    ok()
    await generate({ ...base, schema })
    const second = await generate({ ...base, schema })
    expect(callStructured).toHaveBeenCalledTimes(1)
    expect(second).toMatchObject({ ok: true, cached: true, json: { title: "a", n: 1 } })
    if (second.ok) expect(second.usage.totalTokens).toBe(0)
    expect(logUsage).toHaveBeenCalledTimes(1)
  })

  it("serves the cache even when the budget is used up", async () => {
    ok()
    await generate({ ...base, schema })
    vi.mocked(checkBudgets).mockResolvedValue({ kind: "budget_exceeded", scope: "monthly", message: "x" })
    expect(await generate({ ...base, schema })).toMatchObject({ ok: true, cached: true })
  })

  it("bypass skips the read and refreshes the entry", async () => {
    ok()
    await generate({ ...base, schema })
    callStructured.mockResolvedValue({ text: "", object: { title: "b", n: 2 }, usage: usage(1, 1) })
    const r = await generate({ ...base, schema, cache: "bypass" })
    expect(r).toMatchObject({ cached: false, json: { title: "b", n: 2 } })
    expect(await generate({ ...base, schema })).toMatchObject({ cached: true, json: { title: "b", n: 2 } })
  })

  it("cache off never stores", async () => {
    ok()
    await generate({ ...base, schema, cache: "off" })
    await generate({ ...base, schema, cache: "off" })
    expect(callStructured).toHaveBeenCalledTimes(2)
  })

  it("is off by default for high temperatures", async () => {
    ok()
    await generate({ ...base, schema, temperature: 0.9 })
    await generate({ ...base, schema, temperature: 0.9 })
    expect(callStructured).toHaveBeenCalledTimes(2)
  })

  it("keys differ by model and prompt version", async () => {
    ok()
    await generate({ ...base, schema })
    await generate({ ...base, schema, promptVersion: "2" })
    vi.mocked(resolveTierModel).mockResolvedValue({ ref: "p:other", source: "tier" })
    await generate({ ...base, schema })
    expect(callStructured).toHaveBeenCalledTimes(3)
  })

  it("ignores the per-prompt data nonce in the key", async () => {
    ok()
    const a = { ...base, schema, system: "rules nonce=aaa", dataNonce: "aaa" }
    const b = { ...base, schema, system: "rules nonce=bbb", dataNonce: "bbb" }
    await generate(a)
    expect(await generate(b)).toMatchObject({ cached: true })
  })

  it("supports a custom key input such as rubric + answer", async () => {
    ok()
    await generate({ ...base, schema, cacheKeyInput: { rubric: "r", answer: "a" }, messages: [{ role: "user", content: "v1 text" }] })
    const hit = await generate({ ...base, schema, cacheKeyInput: { rubric: "r", answer: "a" }, messages: [{ role: "user", content: "v2 text" }] })
    expect(hit).toMatchObject({ cached: true })
  })
})

describe("capabilities, embed, transcribe", () => {
  it("derives capabilities from the resolved model", async () => {
    traits.mockResolvedValue({ jsonSchema: false, vision: true, contextTokens: 32000 })
    vi.mocked(provider.hasTranscriber).mockResolvedValue(true)
    expect(await capabilities("L", "u1")).toEqual({
      jsonSchema: false,
      vision: true,
      audioIn: true,
      audioOut: false,
      contextTokens: 32000,
    })
  })

  it("reports no capabilities without a model", async () => {
    vi.mocked(resolveTierModel).mockResolvedValue(null)
    expect(await capabilities("S", "u1")).toMatchObject({ jsonSchema: false, vision: false, contextTokens: 0 })
  })

  it("embeds through the ledger and reports unavailable when unconfigured", async () => {
    vi.mocked(provider.callEmbed).mockResolvedValue({ embeddings: [[1, 2]], usage: { tokens: 12 } })
    const r = await embed(["a"], { userId: "u1" })
    expect(r).toMatchObject({ ok: true, embeddings: [[1, 2]] })
    expect(logUsage).toHaveBeenCalledWith("u1", "p:embed", "embedding", { inputTokens: 12, outputTokens: 0 })
    vi.mocked(provider.embeddingRef).mockResolvedValueOnce(null)
    expect(await embed(["a"], { userId: "u1" })).toMatchObject({ ok: false, error: { kind: "unavailable" } })
  })

  it("transcribe is unavailable without a transcription model", async () => {
    expect(await transcribe({ data: new Uint8Array() }, { userId: "u1" })).toMatchObject({
      ok: false,
      error: { kind: "unavailable" },
    })
  })
})
