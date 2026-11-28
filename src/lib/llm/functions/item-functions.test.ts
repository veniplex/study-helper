import { beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("server-only", () => ({}))
vi.mock("@/lib/ai/usage", () => ({ logUsage: vi.fn(async () => undefined) }))
vi.mock("@/lib/audit", () => ({ logAudit: vi.fn(async () => undefined) }))
vi.mock("../tiers", () => ({ resolveTierModel: vi.fn(), inSmallModelMode: vi.fn(async () => false) }))
vi.mock("../budget", () => ({ checkBudgets: vi.fn(async () => null), noteJobUsage: vi.fn() }))
vi.mock("../provider", () => ({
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

import { economicsCourse, goldenPromptChunks } from "@/lib/knowledge/golden"
import { allowedForms } from "@/lib/items/forms"
import { screenCandidates, type ItemCandidate } from "@/lib/items/pipeline"
import { createItemsFakeModel } from "@/lib/items/golden/fake-model"
import { planSlots, levelTargets, missingByLevel, questionTarget } from "@/lib/items/mix"
import { checkBudgets } from "../budget"
import { createLruCache, setLlmCacheStore } from "../cache"
import * as provider from "../provider"
import { resolveTierModel } from "../tiers"
import type { LlmUsage } from "../types"
import { adaptItem } from "./adapt-item"
import { elaborationPrompts } from "./elaboration-prompts"
import { generateQuestions, type GenerateQuestionsInput } from "./generate-questions"
import { generateRecallCards, type GenerateCardsInput } from "./generate-recall-cards"
import { memoryAid } from "./memory-aid"

const callStructured = vi.mocked(provider.callStructured)
const callText = vi.mocked(provider.callText)

const allChunks = goldenPromptChunks(economicsCourse)
const topic = economicsCourse.topics[1]!
const topicChunks = topic.chunks.map((n) => allChunks[n - 1]!)
const elements = topic.elements.map((e, i) => ({
  id: `el${i + 1}`,
  type: e.type,
  title: e.title,
  statement: e.statement,
  difficulty: e.difficulty,
  chunkIds: e.sources.map((s) => topicChunks[s - 1]!.id),
}))

const booked: LlmUsage[] = []
const ctx = { userId: "u1", moduleId: "m1", jobId: "j1", language: "en", onUsage: (u: LlmUsage) => void booked.push(u) }

function wire(fake: ReturnType<typeof createItemsFakeModel>) {
  callStructured.mockImplementation(async (call) => fake.respond(call))
  callText.mockImplementation(async (call) => fake.respond(call))
}

beforeEach(() => {
  vi.clearAllMocks()
  booked.length = 0
  setLlmCacheStore(createLruCache())
  vi.mocked(resolveTierModel).mockResolvedValue({ ref: "p:small", source: "tier" })
  vi.mocked(checkBudgets).mockResolvedValue(null)
  vi.mocked(provider.traitsForRef).mockResolvedValue({ jsonSchema: true, vision: false, contextTokens: 128_000 })
})

const cardsInput = (over: Partial<GenerateCardsInput> = {}): GenerateCardsInput => ({
  topic: { title: topic.title },
  elements: elements.map((e) => ({ id: e.id, type: e.type, title: e.title, statement: e.statement, wanted: 1, chunkIds: e.chunkIds })),
  chunks: topicChunks,
  ...over,
})

describe("F06 generateRecallCards", () => {
  it("returns candidates per element with real element ids and chunk ids, in tier S, material as data", async () => {
    const fake = createItemsFakeModel()
    wire(fake)
    const out = await generateRecallCards(cardsInput(), ctx)
    expect(out.ok).toBe(true)
    if (!out.ok) return
    const { candidates } = out.run
    expect(candidates).toHaveLength(elements.length)
    expect(candidates.map((c) => c.elementId)).toEqual(elements.map((e) => e.id))
    for (const c of candidates) {
      // Sources are the element's own chunks, resolved from the tag the model cited.
      expect(elements.find((e) => e.id === c.elementId)!.chunkIds).toEqual(expect.arrayContaining(c.sourceChunkIds))
      expect(c.citedFallback).toBe(false)
    }
    expect(out.envelope).toMatchObject({ function: "F06", prompt_version: "1" })
    expect(booked).toHaveLength(1)
    const req = callStructured.mock.calls[0]![0]
    expect(req.system).not.toContain("percentage change")
    expect(req.messages[0]!.content).toMatch(/<<<DATA nonce=\w+ kind="chunk" id="C1"/)
    expect(req.messages[0]!.content).toContain("cards wanted: 1")
    expect(req.messages[0]!.content).toContain("card types allowed: relation, cloze, example")
    expect(req.messages[0]!.content).not.toContain("Settings (may be empty):\n\nundefined")
  })

  it("asks for exactly the wanted number of cards; extras and unknown elements are dropped", async () => {
    const fake = createItemsFakeModel({
      cards: (o) => ({ cards: [...o.cards, { ...o.cards[0]!, front: "Another question about this?" }, { ...o.cards[0]!, element: "E99" }] }),
    })
    wire(fake)
    const out = await generateRecallCards(cardsInput(), ctx)
    expect(out.ok).toBe(true)
    if (!out.ok) return
    expect(out.run.candidates).toHaveLength(elements.length)
    expect(out.run.dropped.map((d) => d.reason).sort()).toEqual(["over_target", "unknown_element"])
    const two = await generateRecallCards(cardsInput({ elements: [{ ...cardsInput().elements[0]!, wanted: 2 }] }), ctx)
    expect(two.ok && two.run.candidates).toHaveLength(2)
  })

  it("falls back to the element's chunks when the model cites nothing usable", async () => {
    wire(createItemsFakeModel({ cards: (o) => ({ cards: o.cards.map((c) => ({ ...c, sources: ["C99"] })) }) }))
    const out = await generateRecallCards(cardsInput(), ctx)
    expect(out.ok && out.run.candidates.every((c) => c.citedFallback && c.sourceChunkIds.length > 0)).toBe(true)
  })

  it("repair: the failing cards go back once and the corrected ones come back", async () => {
    const fake = createItemsFakeModel({
      cards: (o, { call }) =>
        call === 0
          ? { cards: o.cards.map((c, i) => (i === 0 ? { ...c, front: "Is demand elastic?", back: "Yes" } : c)) }
          : o,
    })
    wire(fake)
    const out = await generateRecallCards(cardsInput(), ctx)
    expect(out.ok).toBe(true)
    if (!out.ok) return
    const byKey = new Map<string, typeof out.run.candidates[number]>()
    const list: ItemCandidate[] = out.run.candidates.map((c, i) => {
      byKey.set(`k${i}`, c)
      return { key: `k${i}`, kind: "card", elementIds: [c.elementId], level: "recall", payload: { front: c.front, back: c.back, cardType: c.cardType }, sourceChunkIds: c.sourceChunkIds }
    })
    const screened = await screenCandidates(list, {
      repair: async (failures) => {
        const res = await out.run.repair(failures.map((f) => ({ card: byKey.get(f.candidate.key)!, issues: f.failure.issues })))
        if (!res.ok) return res
        return { ok: true, usage: res.usage, candidates: res.candidates.map((c) => ({ key: failures[0]!.candidate.key, kind: "card" as const, elementIds: [c.elementId], level: "recall" as const, payload: { front: c.front, back: c.back, cardType: c.cardType }, sourceChunkIds: c.sourceChunkIds })) }
      },
    })
    expect(screened.repairs).toBe(1)
    expect(screened.failed).toEqual([])
    expect(screened.passed).toHaveLength(elements.length)
    // The repair call sees the model's own answer and the issue, and nothing but the failing entry.
    const repairCall = callStructured.mock.calls.at(-1)![0]
    expect(repairCall.messages).toHaveLength(3)
    expect(repairCall.messages[2]!.content).toContain("yes-or-no")
    expect(fake.count("cards")).toBe(2)
  })

  it("budget stop and missing model are typed errors; an empty input is refused", async () => {
    wire(createItemsFakeModel())
    vi.mocked(checkBudgets).mockResolvedValue({ kind: "budget_exceeded", scope: "daily", message: "used up" })
    const budget = await generateRecallCards(cardsInput(), ctx)
    expect(budget.ok).toBe(false)
    if (!budget.ok) expect(budget.error.kind).toBe("budget_exceeded")
    vi.mocked(checkBudgets).mockResolvedValue(null)
    vi.mocked(resolveTierModel).mockResolvedValue(null)
    const none = await generateRecallCards(cardsInput(), ctx)
    expect(none.ok).toBe(false)
    if (!none.ok) expect(none.error).toMatchObject({ kind: "unavailable", reason: "no_model" })
    expect((await generateRecallCards(cardsInput({ elements: [] }), ctx)).ok).toBe(false)
  })

  it("bypassCache asks the model again even when the answer is cached", async () => {
    const fake = createItemsFakeModel()
    wire(fake)
    await generateRecallCards(cardsInput(), ctx)
    await generateRecallCards(cardsInput(), ctx)
    expect(fake.count("cards")).toBe(1)
    await generateRecallCards(cardsInput({ bypassCache: true }), ctx)
    expect(fake.count("cards")).toBe(2)
  })
})

const questionsInput = (over: Partial<GenerateQuestionsInput> = {}): GenerateQuestionsInput => {
  const missing = missingByLevel(levelTargets(questionTarget(elements.length)), {})
  const slots = planSlots({ elements: elements.map((e) => ({ id: e.id, type: e.type, difficulty: e.difficulty })), existing: new Map(), missing })
  return {
    topic: { title: topic.title },
    slots: slots.map((s) => ({ ...s, forms: allowedForms(elements.find((e) => e.id === s.elementId)!.type, s.level) })),
    elements: elements.map((e) => ({ id: e.id, type: e.type, title: e.title, statement: e.statement, chunkIds: e.chunkIds })),
    siblings: elements.map((e) => ({ title: e.title, statement: e.statement })),
    chunks: topicChunks,
    exam: { format: "written", questionStyles: ["calculation", "short answer"] },
    ...over,
  }
}

describe("F07 generateQuestions", () => {
  it("answers exactly the planned slots with finalised blocks (level, element, sources set by code)", async () => {
    const fake = createItemsFakeModel()
    wire(fake)
    const input = questionsInput()
    const out = await generateQuestions(input, ctx)
    expect(out.ok).toBe(true)
    if (!out.ok) return
    expect(out.run.candidates.map((c) => c.slotKey)).toEqual(input.slots.map((s) => s.key))
    for (const c of out.run.candidates) {
      const slot = input.slots.find((s) => s.key === c.slotKey)!
      expect(c.level).toBe(slot.level)
      expect(c.block).toMatchObject({ id: "q", scored: true, level: slot.level, knowledge_element_id: slot.elementId })
      expect(slot.forms).toContain((c.block as { type: string }).type)
      expect((c.block as { sources: { chunk_id: string }[] }).sources.map((s) => s.chunk_id)).toEqual(c.sourceChunkIds)
    }
    // Tier L, the settings carry the exam format and styles, siblings and chunks are data blocks.
    const req = callStructured.mock.calls[0]![0]
    const task = req.messages[0]!.content
    expect(task).toContain("Exam format: written")
    expect(task).toContain("Exam question styles to imitate: calculation, short answer")
    expect(task).toMatch(/kind="other" label="other elements"/)
    expect(task).toContain(`${input.slots.length} in total`)
    expect(req.system).not.toContain("percentage change")
    expect(out.envelope).toMatchObject({ function: "F07" })
  })

  it("drops unknown and doubled slots; a skipped slot is simply missing", async () => {
    const input = questionsInput()
    wire(
      createItemsFakeModel({
        questions: (o) => ({ questions: [...o.questions.slice(1), { ...o.questions[1]! }, { ...o.questions[1]!, slot: "S99" }] }),
      })
    )
    const out = await generateQuestions(input, ctx)
    expect(out.ok).toBe(true)
    if (!out.ok) return
    expect(out.run.candidates).toHaveLength(input.slots.length - 1)
    expect(out.run.dropped.map((d) => d.reason).sort()).toEqual(["duplicate_slot", "unknown_slot"])
  })

  it("repair returns corrected questions only for the failing slots", async () => {
    const input = questionsInput()
    const fake = createItemsFakeModel({
      questions: (o, { call }) => (call === 0 ? { questions: o.questions.map((q, i) => (i === 0 ? { ...q, block: { type: "slider" } } : q)) } : o),
    })
    wire(fake)
    const out = await generateQuestions(input, ctx)
    expect(out.ok).toBe(true)
    if (!out.ok) return
    const bad = out.run.candidates[0]!
    const res = await out.run.repair([{ candidate: bad, issues: ["type must be one of: choice"] }])
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.candidates.map((c) => c.slotKey)).toEqual([bad.slotKey])
    expect((res.candidates[0]!.block as { type: string }).type).not.toBe("slider")
    const repairCall = callStructured.mock.calls.at(-1)![0]
    expect(repairCall.messages[2]!.content).toContain(bad.slotKey)
  })

  it("budget stop, missing model and empty input are typed failures", async () => {
    wire(createItemsFakeModel())
    vi.mocked(checkBudgets).mockResolvedValue({ kind: "budget_exceeded", scope: "job", message: "cap" })
    const b = await generateQuestions(questionsInput(), ctx)
    expect(!b.ok && b.error.kind).toBe("budget_exceeded")
    vi.mocked(checkBudgets).mockResolvedValue(null)
    vi.mocked(resolveTierModel).mockResolvedValue(null)
    const n = await generateQuestions(questionsInput(), ctx)
    expect(!n.ok && n.error.kind).toBe("unavailable")
    expect((await generateQuestions(questionsInput({ slots: [] }), ctx)).ok).toBe(false)
  })
})

describe("F10, F11, F12", () => {
  const card = { front: "What is price elasticity of demand?", back: "The percentage change in quantity demanded divided by the percentage change in price." }
  const el = { type: elements[0]!.type, title: elements[0]!.title, statement: elements[0]!.statement }

  it("F10 returns at most two prompts, never the item's own question, and no cached repeat", async () => {
    const fake = createItemsFakeModel()
    wire(fake)
    const out = await elaborationPrompts({ item: { kind: "card", payload: card }, element: el, related: [{ title: "Other", statement: "Other statement." }] }, ctx)
    expect(out.ok).toBe(true)
    if (!out.ok) return
    expect(out.envelope.result.prompts.map((p) => p.kind)).toEqual(["why", "relate"])
    expect(out.envelope.function).toBe("F10")
    expect(callStructured.mock.calls[0]![0].messages[0]!.content).toMatch(/kind="other" label="item"/)
    // The model echoing the item's own front is filtered out.
    wire(createItemsFakeModel())
    callStructured.mockImplementationOnce(async () => ({ text: "", object: { prompts: [{ kind: "why", text: card.front }] }, usage: { inputTokens: 1, outputTokens: 1 } }))
    const echo = await elaborationPrompts({ item: { kind: "card", payload: card }, element: el, related: [], bypassCache: true }, ctx)
    expect(echo.ok).toBe(false)
  })

  it("F11 returns an ungrounded aid, flagged as such, short; an over-long one is refused", async () => {
    wire(createItemsFakeModel())
    const now = () => new Date("2026-01-01T00:00:00Z")
    const out = await memoryAid({ item: { kind: "card", payload: card }, element: el, requestedKind: "analogy" }, ctx, now)
    expect(out.ok).toBe(true)
    if (!out.ok) return
    expect(out.envelope.result.aid).toMatchObject({ kind: "analogy", ungrounded: true, promptVersion: "F11@1", createdAt: "2026-01-01T00:00:00.000Z" })
    expect(out.envelope.self_check.grounded).toBe(false)
    expect(callStructured.mock.calls[0]![0].messages[0]!.content).toContain("asked for: analogy")
    callStructured.mockImplementationOnce(async () => ({ text: "", object: { kind: "mnemonic", text: "word ".repeat(130), limits: "" }, usage: { inputTokens: 1, outputTokens: 1 } }))
    const long = await memoryAid({ item: { kind: "card", payload: card }, element: el }, ctx)
    expect(long.ok).toBe(false)
  })

  it("F12 adapts a card for every instruction, keeps the original untouched, and offers a repair round", async () => {
    const fake = createItemsFakeModel()
    wire(fake)
    for (const instruction of ["simpler", "harder", "other_language", "new_variant"] as const) {
      const out = await adaptItem(
        { instruction, targetLanguage: instruction === "other_language" ? "de" : undefined, item: { kind: "card", payload: card, level: "recall" }, element: { id: "el1", ...el }, chunks: topicChunks.slice(0, 2), forms: [] },
        ctx
      )
      expect(out.ok, instruction).toBe(true)
      if (!out.ok) continue
      const cand = out.run.candidate
      expect(cand.kind).toBe("card")
      expect((cand.payload as { front: string }).front).not.toBe(card.front)
      expect(cand.elementId).toBe("el1")
      expect(topicChunks.slice(0, 2).map((c) => c.id)).toEqual(expect.arrayContaining(cand.sourceChunkIds))
      if (instruction === "other_language") expect((cand.payload as { front: string }).front).toContain("[de]")
    }
    expect(card.front).toBe("What is price elasticity of demand?")
    const out = await adaptItem({ instruction: "simpler", item: { kind: "card", payload: card, level: "recall" }, element: { id: "el1", ...el }, chunks: topicChunks.slice(0, 2), forms: [] }, ctx)
    if (!out.ok) throw new Error("expected ok")
    const repaired = await out.run.repair(["the front is a yes-or-no question"])
    expect(repaired.ok).toBe(true)
    expect(callStructured.mock.calls.at(-1)![0].messages[2]!.content).toContain("yes-or-no")
  })

  it("F12 adapts a question block and needs sources; F10/F11/F12 report an unavailable model", async () => {
    wire(createItemsFakeModel())
    const block = { type: "choice", id: "q", prompt: "Which is it?", options: [{ id: "a", text: "A" }, { id: "b", text: "B" }, { id: "c", text: "C" }], correct: ["a"], feedback: { correct: "c", wrong: "w" } }
    const out = await adaptItem({ instruction: "new_variant", item: { kind: "question", payload: { block }, level: "understand" }, element: { id: "el1", ...el }, chunks: topicChunks.slice(0, 1), forms: ["choice", "cloze"] }, ctx)
    expect(out.ok).toBe(true)
    if (out.ok) expect(out.run.candidate.payload).toMatchObject({ id: "q", scored: true, level: "understand", knowledge_element_id: "el1" })
    const none = await adaptItem({ instruction: "simpler", item: { kind: "card", payload: card, level: "recall" }, element: { id: "el1", ...el }, chunks: [], forms: [] }, ctx)
    expect(!none.ok && none.error.reason).toBe("no_sources")
    vi.mocked(resolveTierModel).mockResolvedValue(null)
    expect((await elaborationPrompts({ item: { kind: "card", payload: card }, element: el, related: [] }, ctx)).ok).toBe(false)
    expect((await memoryAid({ item: { kind: "card", payload: card }, element: el }, ctx)).ok).toBe(false)
    const unavailable = await adaptItem({ instruction: "simpler", item: { kind: "card", payload: card, level: "recall" }, element: { id: "el1", ...el }, chunks: topicChunks.slice(0, 1), forms: [] }, ctx)
    expect(!unavailable.ok && unavailable.error.kind).toBe("unavailable")
  })

  it("budget stops are typed for F10, F11 and F12", async () => {
    wire(createItemsFakeModel())
    vi.mocked(checkBudgets).mockResolvedValue({ kind: "budget_exceeded", scope: "daily", message: "used up" })
    const a = await elaborationPrompts({ item: { kind: "card", payload: card }, element: el, related: [] }, ctx)
    const b = await memoryAid({ item: { kind: "card", payload: card }, element: el }, ctx)
    const c = await adaptItem({ instruction: "simpler", item: { kind: "card", payload: card, level: "recall" }, element: { id: "el1", ...el }, chunks: topicChunks.slice(0, 1), forms: [] }, ctx)
    for (const r of [a, b, c]) expect(!r.ok && r.error.kind).toBe("budget_exceeded")
  })
})
