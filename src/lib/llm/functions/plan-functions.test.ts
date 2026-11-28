import { beforeEach, describe, expect, it, vi } from "vitest"
import { loadPrompt } from "../prompts"
import { templatePlaceholders } from "../prompts"

const gatewayMock = vi.hoisted(() => ({
  functionAvailability: vi.fn(),
  generate: vi.fn(),
}))
vi.mock("../gateway", () => gatewayMock)

import { estimateEffort, toEstimates, type EffortTopicInput } from "./estimate-effort"
import {
  generateInsightNarrative,
  insightFactsSchema,
  narrativeFromTemplates,
  narrativeProblem,
  toneProblems,
  INSIGHT_ACTION_VERBS,
  type InsightFacts,
} from "./insight-narrative"

const facts = (over: Partial<InsightFacts> = {}): InsightFacts => ({
  language: "en",
  week: { weekStart: "2026-03-02", activeDays: 5, studyMinutes: 210, plannedMinutes: 240, doneMinutes: 210, reviews: 120, answers: 40, streak: 5, dueToday: 30, queueMinutes: 15 },
  calibration: { sureAnswers: 40, sureWrongShare: 0.25 },
  courses: [
    {
      id: "c1",
      title: "Microeconomics",
      examInDays: 12,
      readiness: 0.62,
      readinessChange: 0.04,
      elements: 80,
      planStatus: "on_track",
      shortfallMin: 0,
      mocksDone: 0,
      weakTopics: [
        { id: "t1", title: "Price elasticity", readiness: 0.41 },
        { id: "t2", title: "Market forms", readiness: 0.7 },
      ],
    },
  ],
  ...over,
})

describe("F20 input can only carry numbers, ids and titles", () => {
  it("accepts the aggregated facts", () => {
    expect(() => insightFactsSchema.parse(facts())).not.toThrow()
  })
  it("rejects any extra field, at every level, so answer text cannot be added", () => {
    const f = facts() as unknown as Record<string, unknown>
    expect(() => insightFactsSchema.parse({ ...f, answers: ["my free text"] })).toThrow()
    expect(() => insightFactsSchema.parse({ ...f, week: { ...(f.week as object), lastAnswer: "text" } })).toThrow()
    const c = (f.courses as Record<string, unknown>[])[0]!
    expect(() => insightFactsSchema.parse({ ...f, courses: [{ ...c, notes: "text" }] })).toThrow()
    expect(() => insightFactsSchema.parse({ ...f, courses: [{ ...c, weakTopics: [{ id: "t", title: "T", readiness: 0.1, answer: "x" }] }] })).toThrow()
  })
  it("the type has no string field other than ids, titles, dates and enums (compile-time guard)", () => {
    // A value of the type, with only the allowed keys, type-checks; adding `answer` would not.
    const ok: InsightFacts = facts()
    // @ts-expect-error `answer` is not part of the input type
    const bad: InsightFacts = { ...ok, answer: "text" }
    expect(bad).toBeDefined()
  })
  it("the prompt carries exactly the validated facts and nothing else", async () => {
    gatewayMock.functionAvailability.mockResolvedValue({ available: true })
    gatewayMock.generate.mockResolvedValue({ ok: false, error: { kind: "provider_error", message: "x" }, usage: { inputTokens: 0, outputTokens: 0 }, model: "m" })
    await generateInsightNarrative(facts(), { userId: "u" })
    const call = gatewayMock.generate.mock.calls.at(-1)![0] as { messages: { content: string }[] }
    expect(call.messages[0]!.content).toContain("Price elasticity")
    const json = /<<<DATA[^\n]*>>>\n([\s\S]*?)\n<<<END DATA/.exec(call.messages[0]!.content)![1]!
    expect(() => insightFactsSchema.parse(JSON.parse(json))).not.toThrow()
  })
})

describe("F20 template fallback", () => {
  it.each(["en", "de"] as const)("writes three statements with valid actions in %s", (language) => {
    const n = narrativeFromTemplates(facts({ language }))
    expect(n.statements).toHaveLength(3)
    for (const s of n.statements) {
      expect(INSIGHT_ACTION_VERBS).toContain(s.action.verb)
      expect(toneProblems(s.text)).toEqual([])
      expect(s.text.length).toBeLessThanOrEqual(200)
    }
    expect(narrativeProblem(n, facts({ language }))).toBeNull()
  })

  it("names the weakest topic of the nearest exam and links the action to it", () => {
    const n = narrativeFromTemplates(facts())
    const s = n.statements[1]!
    expect(s.text).toContain("Microeconomics is at 62 percent, up 4 points")
    expect(s.text).toContain("Price elasticity at 41 percent")
    expect(s.action).toEqual({ verb: "practise_topic", ref: "t1" })
  })

  it("speaks German with the du form", () => {
    const n = narrativeFromTemplates(facts({ language: "de" }))
    expect(n.statements[0]!.text).toBe("Du hast an 5 von 7 Tagen gelernt: 210 von 240 geplanten Minuten erledigt.")
    expect(n.statements[1]!.text).toContain("Microeconomics steht bei 62 Prozent, 4 Punkte mehr.")
  })

  it("a quiet week reads as information, never as a fault", () => {
    const quiet = facts({ week: { ...facts().week, activeDays: 0, studyMinutes: 0, doneMinutes: 0 } })
    expect(narrativeFromTemplates(quiet).statements[0]!.text).toBe("No study session this week yet. Ten minutes is enough to start.")
  })

  it("flags what blocks the plan: shortfall, missing mock exam, calibration, missing material", () => {
    const f = facts({
      courses: [
        { ...facts().courses[0]!, planStatus: "infeasible", shortfallMin: 90, readiness: null, weakTopics: [] },
        { id: "c2", title: "Anatomy", examInDays: 40, readiness: null, readinessChange: null, elements: 0, planStatus: "none", shortfallMin: 0, mocksDone: 0, weakTopics: [] },
      ],
    })
    const texts = narrativeFromTemplates(f).statements
    expect(texts[1]!.action).toEqual({ verb: "rebalance_plan", ref: "c1" })
    expect(texts.some((s) => s.text.includes("90 minutes"))).toBe(true)
  })

  it("always yields three statements, even with no course at all", () => {
    const n = narrativeFromTemplates(facts({ courses: [], calibration: { sureAnswers: 0, sureWrongShare: null }, week: { ...facts().week, dueToday: 0 } }))
    expect(n.statements).toHaveLength(3)
  })
})

describe("F20 model path", () => {
  beforeEach(() => {
    gatewayMock.functionAvailability.mockReset()
    gatewayMock.generate.mockReset()
  })
  const ok = (statements: unknown) => ({ ok: true, json: { statements }, usage: { inputTokens: 1, outputTokens: 1 }, model: "p:m", cached: false })
  const three = (text: string, action: object = { verb: "start_session" }) => [
    { text, action },
    { text: "Second point.", action },
    { text: "Third point.", action },
  ]

  it("uses the template when no model is available", async () => {
    gatewayMock.functionAvailability.mockResolvedValue({ available: false, error: { kind: "unavailable", message: "none", reason: "no_model" } })
    const r = await generateInsightNarrative(facts(), { userId: "u" })
    expect(r.source).toBe("template")
    expect(r.reason).toBe("no_model")
    expect(r.narrative.statements).toHaveLength(3)
    expect(gatewayMock.generate).not.toHaveBeenCalled()
  })

  it("accepts a well-formed model answer", async () => {
    gatewayMock.functionAvailability.mockResolvedValue({ available: true })
    gatewayMock.generate.mockResolvedValue(ok(three("Five study days this week.", { verb: "practise_topic", ref: "t1" })))
    const r = await generateInsightNarrative(facts(), { userId: "u" })
    expect(r.source).toBe("model")
    expect(r.envelope?.function).toBe("F20")
  })

  it.each([
    ["an exclamation mark", three("Great week!")],
    ["a guilt word", three("You failed to study on Monday.")],
    ["an unknown topic ref", three("Fine.", { verb: "practise_topic", ref: "ghost" })],
    ["a ref on start_session", three("Fine.", { verb: "start_session", ref: "c1" })],
  ])("falls back to the template for %s", async (_name, statements) => {
    gatewayMock.functionAvailability.mockResolvedValue({ available: true })
    gatewayMock.generate.mockResolvedValue(ok(statements))
    const r = await generateInsightNarrative(facts(), { userId: "u" })
    expect(r.source).toBe("template")
    expect(r.reason).toBeTruthy()
  })

  it("falls back on a model error and on a thrown error", async () => {
    gatewayMock.functionAvailability.mockResolvedValue({ available: true })
    gatewayMock.generate.mockResolvedValueOnce({ ok: false, error: { kind: "rate_limited", message: "x" }, usage: { inputTokens: 0, outputTokens: 0 }, model: "m" })
    expect((await generateInsightNarrative(facts(), { userId: "u" })).source).toBe("template")
    gatewayMock.generate.mockRejectedValueOnce(new Error("boom"))
    expect((await generateInsightNarrative(facts(), { userId: "u" })).source).toBe("template")
  })
})

describe("F19", () => {
  const topic = (over: Partial<EffortTopicInput> = {}): EffortTopicInput => ({
    id: "t1",
    title: "Topic",
    weight: 5,
    elements: { concept: 5 },
    difficulty: [0, 0, 5, 0, 0],
    formula: { learn: 40, consolidate: 20, simulate: 10 },
    current: null,
    ...over,
  })

  it("clamps the model's numbers to the band around the formula and keeps the formula for skipped topics", () => {
    const r = toEstimates(
      { topics: [{ id: "t1", learn: 500, consolidate: 22, simulate: 12 }] },
      [topic(), topic({ id: "t2" })]
    )
    expect(r.estimates[0]).toEqual({ id: "t1", effort: { learn: 40, consolidate: 22, simulate: 12 }, rejected: ["learn"] })
    expect(r.estimates[1]!.effort).toEqual({ learn: 40, consolidate: 20, simulate: 10 })
  })

  it("calls the gateway with the topics wrapped as data and returns clamped estimates", async () => {
    gatewayMock.generate.mockResolvedValue({
      ok: true,
      json: { topics: [{ id: "t1", learn: 55, consolidate: 20, simulate: 10 }] },
      usage: { inputTokens: 1, outputTokens: 1 },
      model: "p:m",
      cached: false,
    })
    const r = await estimateEffort(
      { topics: [topic()], pace: { secondsPerReview: null, reviewSamples: 0, doneRatio: null, doneDays: 0 }, examFormat: "written" },
      { userId: "u" }
    )
    expect(r.ok).toBe(true)
    if (r.ok) expect(r.envelope.result.estimates[0]!.effort.learn).toBe(55)
    const req = gatewayMock.generate.mock.calls.at(-1)![0] as { functionId: string; tier: string; messages: { content: string }[] }
    expect(req.functionId).toBe("F19")
    expect(req.tier).toBe("S")
    expect(req.messages[0]!.content).toContain("<<<DATA nonce=")
  })
})

describe("prompt files", () => {
  it("F19 and F20 load and use only placeholders the functions supply", async () => {
    const f19 = await loadPrompt("F19")
    const f20 = await loadPrompt("F20")
    expect(f19.version).toBe("1")
    expect(f20.version).toBe("1")
    expect(templatePlaceholders(f19.task).sort()).toEqual(["exam_format", "pace_block", "topic_count", "topics_block"])
    expect(templatePlaceholders(f20.task).sort()).toEqual(["facts_block", "output_language"])
    expect(f19.examples.length).toBeGreaterThanOrEqual(3)
    expect(f20.examples.length).toBeGreaterThanOrEqual(3)
  })
  it("F20's system prompt forbids moralising and lists exactly the action verbs", async () => {
    const f20 = await loadPrompt("F20")
    for (const v of INSIGHT_ACTION_VERBS) expect(f20.system).toContain(`\`${v}\``)
    expect(f20.system).toMatch(/never moralise/i)
    expect(f20.system).toMatch(/no exclamation marks/i)
  })
})
