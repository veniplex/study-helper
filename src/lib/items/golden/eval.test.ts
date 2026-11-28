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

import { gatewayBlindSolver } from "@/lib/checks/blind-solve"
import { GOLDEN_COURSES } from "@/lib/knowledge/golden"
import { gatewayGroundingChecker } from "@/lib/llm/functions/check-grounding"
import { generateQuestions } from "@/lib/llm/functions/generate-questions"
import { generateRecallCards } from "@/lib/llm/functions/generate-recall-cards"
import { createLruCache, setLlmCacheStore } from "@/lib/llm/cache"
import * as provider from "@/lib/llm/provider"
import { resolveTierModel } from "@/lib/llm/tiers"
import { COGNITIVE_LEVELS } from "@/lib/model"
import { createItemsFakeModel, type ItemsFakeOptions } from "./fake-model"
import { expectedShape, goldenItemTopics, shapeProblems } from "./expected"
import { evaluateItemsCourse, formatItemsEval, type ItemsEvalDeps } from "./eval"

const callStructured = vi.mocked(provider.callStructured)
const callText = vi.mocked(provider.callText)

function deps(opts: ItemsFakeOptions = {}, extra: Partial<ItemsEvalDeps> = {}): ItemsEvalDeps {
  const fake = createItemsFakeModel(opts)
  callStructured.mockImplementation(async (call) => fake.respond(call))
  callText.mockImplementation(async (call) => fake.respond(call))
  return { cards: generateRecallCards, questions: generateQuestions, checker: gatewayGroundingChecker, solver: gatewayBlindSolver(), embed: null, ...extra }
}

beforeEach(() => {
  vi.clearAllMocks()
  setLlmCacheStore(createLruCache())
  vi.mocked(resolveTierModel).mockResolvedValue({ ref: "p:big", source: "tier" })
  vi.mocked(provider.traitsForRef).mockResolvedValue({ jsonSchema: true, vision: false, contextTokens: 128_000 })
})

describe("golden courses: expected shape", () => {
  it("every golden course has topics with elements whose chunk ids exist", () => {
    for (const course of GOLDEN_COURSES) {
      const topics = goldenItemTopics(course)
      expect(topics.length, course.field).toBeGreaterThan(0)
      for (const t of topics) for (const e of t.elements) {
        expect(e.chunkIds.length).toBeGreaterThan(0)
        for (const id of e.chunkIds) expect(t.chunks.has(id)).toBe(true)
      }
    }
  })

  it("the plan per topic: one card per element, 1.5 questions per element split 30/40/30, forms allowed per slot", () => {
    for (const course of GOLDEN_COURSES) {
      for (const shape of expectedShape(course)) {
        expect(shape.cards).toBeGreaterThanOrEqual(shape.elements)
        expect(shape.questions).toBe(shape.levels.recall + shape.levels.understand + shape.levels.apply)
        expect(shape.slots).toHaveLength(shape.questions)
        for (const l of COGNITIVE_LEVELS) expect(shape.slots.filter((s) => s.level === l)).toHaveLength(shape.levels[l])
        // The mix is within one question of 30/40/30.
        expect(Math.abs(shape.levels.recall - 0.3 * shape.questions)).toBeLessThan(1)
        expect(Math.abs(shape.levels.understand - 0.4 * shape.questions)).toBeLessThan(1)
        for (const s of shape.slots) expect(s.forms.length).toBeGreaterThan(0)
      }
    }
    const econ = expectedShape(GOLDEN_COURSES[0]!)
    expect(econ.map((e) => [e.topic, e.elements, e.cards, e.questions])).toEqual([["t1", 4, 4, 6], ["t2", 5, 5, 8]])
  })

  it("shapeProblems names every deviation", () => {
    const e = expectedShape(GOLDEN_COURSES[0]!)[1]!
    expect(shapeProblems(e, { cards: e.cards, questions: e.questions, levels: e.levels })).toEqual([])
    const problems = shapeProblems(e, { cards: 1, questions: 2, levels: { recall: 2 } })
    expect(problems.join(" ")).toContain("1 cards")
    expect(problems.join(" ")).toContain("2 questions")
    expect(problems).toHaveLength(5)
  })
})

describe("evaluateItemsCourse with a scripted model", () => {
  it("a careful model: every golden course passes every stage and matches the expected shape", async () => {
    for (const course of GOLDEN_COURSES) {
      const r = await evaluateItemsCourse(course, deps(), { userId: "u1", language: course.language })
      expect(r.errors, course.field).toEqual([])
      expect(r.shapeProblems, course.field).toEqual([])
      const shapes = expectedShape(course)
      expect(r.cards).toMatchObject({ requested: shapes.reduce((n, s) => n + s.cards, 0), schemaPassRate: 1, firstTryRate: 1, afterRepairRate: 1, groundingPassRate: 1, duplicatesDropped: 0, repairCalls: 0 })
      expect(r.cards.promoted).toBe(r.cards.requested)
      expect(r.questions).toMatchObject({ requested: shapes.reduce((n, s) => n + s.questions, 0), schemaPassRate: 1, firstTryRate: 1, blindSolveAgreement: 1, groundingPassRate: 1 })
      expect(r.questions.blindChecked).toBeGreaterThan(0)
      // Two slots of one element can come out as the same question: the duplicate check keeps one of them.
      expect(r.questions.promoted + r.questions.duplicatesDropped).toBe(r.questions.requested)
      expect(r.levels.recall + r.levels.understand + r.levels.apply).toBe(r.questions.promoted)
      if (r.questions.duplicatesDropped === 0) {
        expect(r.levels).toEqual(shapes.reduce((m, s) => ({ recall: m.recall + s.levels.recall, understand: m.understand + s.levels.understand, apply: m.apply + s.levels.apply }), { recall: 0, understand: 0, apply: 0 }))
      }
      expect(r.tokens.input).toBeGreaterThan(0)
    }
  })

  it("a sloppy model shows up in the metrics: bad cards repaired once, wrong keys and ambiguity fail the blind solve, grounding failures drop items", async () => {
    const course = GOLDEN_COURSES[0]!
    const r = await evaluateItemsCourse(
      course,
      deps({
        cards: (o, { call }) => (call % 2 === 0 ? { cards: o.cards.map((c, i) => (i === 0 ? { ...c, front: "Is this so?", back: "Yes" } : c)) } : o),
        blind: ({ id }) => (id.endsWith("S1") ? "disagree" : id.endsWith("S2") ? "ambiguous" : "agree"),
        grounding: (i) => (i.statement.includes("Supply") ? "unsupported" : "supported"),
      }),
      { userId: "u1", language: "en" }
    )
    expect(r.cards.firstTryRate).toBeLessThan(1)
    expect(r.cards.afterRepairRate).toBe(1)
    expect(r.cards.repairCalls).toBeGreaterThan(0)
    expect(r.cards.groundingPassRate).toBeLessThan(1)
    expect(r.questions.blindSolveAgreement).toBeLessThan(1)
    expect(r.questions.promoted).toBeLessThan(r.questions.requested)
    expect(formatItemsEval([r])).toContain("blind-solve agreement")
  })

  it("duplicates are dropped by text equality and by embedding similarity", async () => {
    const course = GOLDEN_COURSES[0]!
    // Every card gets the same front: only the first of them is kept.
    const text = await evaluateItemsCourse(course, deps({ cards: (o) => ({ cards: o.cards.map((c) => ({ ...c, front: "What is the one question?" })) }) }), { userId: "u1" })
    expect(text.cards.promoted).toBe(1)
    expect(text.cards.duplicatesDropped).toBe(text.cards.requested - 1)
    // Different fronts, identical vectors: dropped by similarity.
    const emb = await evaluateItemsCourse(course, deps({}, { embed: async (texts) => ({ vectors: texts.map(() => [1, 0, 0]), model: "fake" }) }), { userId: "u1" })
    expect(emb.cards.promoted).toBe(1)
    expect(emb.questions.promoted).toBe(1)
    expect(emb.cards.duplicatesDropped).toBe(emb.cards.requested - 1)
  })

  it("errors of the model are reported, not thrown", async () => {
    const d = deps({ failOnCall: () => new Error("provider down") })
    const r = await evaluateItemsCourse(GOLDEN_COURSES[0]!, d, { userId: "u1" })
    expect(r.errors.length).toBeGreaterThan(0)
    expect(r.cards.promoted).toBe(0)
  })
})
