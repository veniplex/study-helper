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

import { skipGroundingChecker } from "@/lib/llm/functions/check-grounding"
import { gradeOpenAnswer, type GradeModelOutput } from "@/lib/llm/functions/grade-open-answer"
import { checkBudgets } from "@/lib/llm/budget"
import { createLruCache, setLlmCacheStore } from "@/lib/llm/cache"
import * as provider from "@/lib/llm/provider"
import type { ModelCall } from "@/lib/llm/provider"
import { inSmallModelMode, resolveTierModel } from "@/lib/llm/tiers"
import {
  AGREEMENT_TARGET,
  GOLDEN_GRADING_CASES,
  evaluateGrading,
  formatGradingEval,
  perfectModelOutput,
  type GoldenAnswer,
  type GoldenCase,
  type GradeFn,
} from "."

/**
 * Grading consistency harness (9.1) run with scripted models: it checks the
 * post-processing and the metrics, not any real model (that is
 * `scripts/eval/grading.mjs` with EVAL_AI=1).
 */

const callStructured = vi.mocked(provider.callStructured)
const callText = vi.mocked(provider.callText)

function which(call: ModelCall): { c: GoldenCase; a: GoldenAnswer } {
  const user = call.messages[0]!.content
  for (const c of GOLDEN_GRADING_CASES) for (const a of c.answers) if (user.includes(a.answer)) return { c, a }
  throw new Error("answer not found in prompt")
}

function script(make: (c: GoldenCase, a: GoldenAnswer, n: number) => GradeModelOutput) {
  const seen = new Map<string, number>()
  const respond = (call: ModelCall) => {
    const { c, a } = which(call)
    const n = seen.get(a.id) ?? 0
    seen.set(a.id, n + 1)
    const object = make(c, a, n)
    return { text: JSON.stringify(object), object, usage: { inputTokens: 80, outputTokens: 40, totalTokens: 120 } }
  }
  callStructured.mockImplementation(async (call) => respond(call))
  callText.mockImplementation(async (call) => respond(call))
}

const grade: GradeFn = async (c, a) => {
  const out = await gradeOpenAnswer(
    {
      blockId: "b",
      blockType: c.blockType,
      prompt: c.prompt,
      rubric: c.rubric,
      answer: a.answer,
      chunks: c.chunks,
      profile: c.profile,
      ...(c.code ? { code: c.code } : {}),
    },
    { userId: "u1", checker: skipGroundingChecker }
  )
  if (out.kind === "graded") return { score: out.result.score, criteria: out.result.criteria, tokens: out.usage.totalTokens }
  return { score: null, tokens: out.usage.totalTokens }
}

beforeEach(() => {
  vi.clearAllMocks()
  setLlmCacheStore(createLruCache())
  vi.mocked(resolveTierModel).mockResolvedValue({ ref: "p:big", source: "tier" })
  vi.mocked(inSmallModelMode).mockResolvedValue(false)
  vi.mocked(checkBudgets).mockResolvedValue(null)
  vi.mocked(provider.traitsForRef).mockResolvedValue({ jsonSchema: true, vision: false, contextTokens: 128_000 })
})

describe("grading consistency harness", () => {
  it("a faithful model reaches 100% agreement and repeat stability on all three fields", async () => {
    script((c, a) => perfectModelOutput(c, a))
    const e = await evaluateGrading(GOLDEN_GRADING_CASES, grade, { repeats: 3 })
    expect(e.fields.map((f) => f.field)).toEqual(["Economics", "Law", "Computer science"])
    expect(e.withinOneRate).toBe(1)
    expect(e.criteriaAgreementRate).toBe(1)
    expect(e.stabilityRate).toBe(1)
    expect(e.withinOneRate).toBeGreaterThanOrEqual(AGREEMENT_TARGET)
    expect(formatGradingEval(e)).toContain("repeat-run stability 100%")
  })

  it("a generous model that invents quotes is pulled back by the evidence check (fabricated evidence never earns points)", async () => {
    script((c, a) => {
      const o = perfectModelOutput(c, a)
      return {
        ...o,
        criteria: o.criteria.map((x) => ({ ...x, status: "met" as const, points: 20, evidence: x.evidence ?? "an invented quote that is nowhere" })),
      }
    })
    const e = await evaluateGrading(GOLDEN_GRADING_CASES, grade)
    // Every answer that earned nothing by human grading still gets nothing: the invented quotes do not occur.
    for (const c of GOLDEN_GRADING_CASES) {
      for (const a of c.answers) {
        const humanZero = Object.values(a.expected).every((x) => x.status === "missing")
        if (!humanZero) continue
        const s = await grade(c, a)
        // after the failed retry the grading is a self-grade offer; it is never an AI score above 0
        expect(s.score === null || s.score === 0).toBe(true)
      }
    }
    expect(e.fields.every((f) => f.selfGrade + f.graded === f.answers)).toBe(true)
  })

  it("an unstable model shows up in the repeat-run stability", async () => {
    script((c, a, n) => {
      const o = perfectModelOutput(c, a)
      // on every second run the model drops one point of the first `met` criterion's neighbour: forced `missing`
      if (n % 2 === 1) {
        const i = o.criteria.findIndex((x) => x.status === "met")
        if (i >= 0) o.criteria[i] = { ...o.criteria[i]!, status: "missing", points: 0, evidence: null }
      }
      return o
    })
    const e = await evaluateGrading(GOLDEN_GRADING_CASES, grade, { repeats: 2 })
    expect(e.stabilityRate).toBeLessThan(1)
  })

  it("temperature 0 for every call of the harness", async () => {
    script((c, a) => perfectModelOutput(c, a))
    await evaluateGrading([GOLDEN_GRADING_CASES[0]!], grade)
    expect(callStructured.mock.calls.length).toBeGreaterThan(0)
    for (const [call] of callStructured.mock.calls) expect(call.temperature).toBe(0)
  })
})
