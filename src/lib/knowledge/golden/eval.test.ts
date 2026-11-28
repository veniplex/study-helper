import { beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("server-only", () => ({}))
vi.mock("@/lib/ai/usage", () => ({ logUsage: vi.fn(async () => undefined) }))
vi.mock("@/lib/audit", () => ({ logAudit: vi.fn(async () => undefined) }))
vi.mock("@/lib/llm/tiers", () => ({ resolveTierModel: vi.fn(), inSmallModelMode: vi.fn(async () => false) }))
vi.mock("@/lib/llm/budget", () => ({ checkBudgets: vi.fn(async () => null), noteJobUsage: vi.fn() }))
vi.mock("@/lib/llm/provider", () => ({
  callText: vi.fn(),
  callStructured: vi.fn(),
  callEmbed: vi.fn(),
  traitsForRef: vi.fn(),
  hasTranscriber: vi.fn(async () => false),
  hasSpeaker: vi.fn(async () => false),
  embeddingRef: vi.fn(async () => null),
  resolveTranscriber: vi.fn(async () => null),
  resolveSpeaker: vi.fn(async () => null),
}))

import { createLruCache, setLlmCacheStore } from "@/lib/llm/cache"
import { buildTopicMap } from "@/lib/llm/functions/build-topic-map"
import { gatewayGroundingChecker } from "@/lib/llm/functions/check-grounding"
import { extractKnowledgeElements } from "@/lib/llm/functions/extract-knowledge-elements"
import * as provider from "@/lib/llm/provider"
import { resolveTierModel } from "@/lib/llm/tiers"
import { createFakeModel } from "./fake-model"
import { evaluateCourse, formatEval } from "./eval"
import { GOLDEN_COURSES } from "."

beforeEach(() => {
  vi.clearAllMocks()
  setLlmCacheStore(createLruCache())
  vi.mocked(resolveTierModel).mockResolvedValue({ ref: "p:big", source: "tier" })
  vi.mocked(provider.traitsForRef).mockResolvedValue({ jsonSchema: true, vision: false, contextTokens: 128_000 })
})

describe("golden evaluation harness (scripted model)", () => {
  it.each(GOLDEN_COURSES.map((c) => [c.field, c] as const))("a perfect model scores 100%% on %s", async (_f, course) => {
    const fake = createFakeModel({ course })
    vi.mocked(provider.callStructured).mockImplementation(async (call) => fake.respond(call))
    const result = await evaluateCourse(
      course,
      { buildTopicMap, extractKnowledgeElements, checker: gatewayGroundingChecker },
      { userId: "u", language: course.language }
    )
    expect(result.errors).toEqual([])
    expect(result.schemaPassRate).toBe(1)
    expect(result.firstTryRate).toBe(1)
    expect(result.topics).toMatchObject({ found: course.topics.length, expected: course.topics.length, matched: course.topics.length, thinAgreement: course.topics.length })
    expect(result.elements.total).toBe(course.topics.reduce((n, t) => n + t.elements.length, 0))
    expect(result.elements.screenPassRate).toBe(1)
    expect(result.elements.groundingPassRate).toBe(1)
    expect(result.tokens.input).toBeGreaterThan(0)
    expect(formatEval([result])).toContain(course.field)
  })

  it("reports a weak model: unsupported statements lower the grounding rate", async () => {
    const course = GOLDEN_COURSES[1]!
    const fake = createFakeModel({ course, grounding: (i) => (i.statement.includes("offer") ? "unsupported" : "supported") })
    vi.mocked(provider.callStructured).mockImplementation(async (call) => fake.respond(call))
    const result = await evaluateCourse(
      course,
      { buildTopicMap, extractKnowledgeElements, checker: gatewayGroundingChecker },
      { userId: "u" }
    )
    expect(result.elements.groundingPassRate).toBeLessThan(1)
    expect(result.elements.groundingPassRate).toBeGreaterThan(0)
  })

  it("reports an F02 failure as an error instead of throwing", async () => {
    vi.mocked(provider.callStructured).mockResolvedValue({ text: "", object: { topics: 1 }, usage: { inputTokens: 3, outputTokens: 3 } })
    vi.mocked(provider.callText).mockResolvedValue({ text: "x", usage: { inputTokens: 3, outputTokens: 3 } })
    const result = await evaluateCourse(
      GOLDEN_COURSES[0]!,
      { buildTopicMap, extractKnowledgeElements, checker: gatewayGroundingChecker },
      { userId: "u" }
    )
    expect(result.errors[0]).toMatch(/F02: invalid_output/)
    expect(result.schemaPassRate).toBe(0)
    expect(result.tokens.input).toBeGreaterThan(0)
  })
})
