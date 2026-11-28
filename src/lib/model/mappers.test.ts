import { describe, expect, it } from "vitest"
import {
  AI_FUNCTION_IDS,
  examFormatFromGoalType,
  FSRS_RATINGS,
  isLeafChunk,
  KNOWLEDGE_TYPES,
  legacyCardPayload,
  legacyQuestionPayload,
  legacyRef,
  makeLocator,
  memoryStateFromFlashcard,
  parseLegacyRef,
  ratingFromResult,
  requiresSources,
  toConceptMaterialStatus,
} from "."

describe("enums", () => {
  it("covers the concept's catalogues", () => {
    expect(KNOWLEDGE_TYPES).toHaveLength(8)
    expect(AI_FUNCTION_IDS).toHaveLength(20)
    expect(AI_FUNCTION_IDS[0]).toBe("F01")
    expect(AI_FUNCTION_IDS[19]).toBe("F20")
    expect(FSRS_RATINGS).toEqual({ again: 1, hard: 2, good: 3, easy: 4 })
  })
})

describe("requiresSources", () => {
  it("binds generated and exam content only", () => {
    expect(requiresSources("generated")).toBe(true)
    expect(requiresSources("original_exam")).toBe(true)
    expect(requiresSources("legacy")).toBe(false)
    expect(requiresSources("manual")).toBe(false)
    expect(requiresSources("anki")).toBe(false)
  })
})

describe("ratingFromResult (7.4)", () => {
  it("maps first-try correct to good and second-try correct to hard", () => {
    expect(ratingFromResult({ score: 1, maxScore: 1, attemptNo: 1 }).rating).toBe(3)
    expect(ratingFromResult({ score: 1, maxScore: 1, attemptNo: 2 }).rating).toBe(2)
  })
  it("maps score bands", () => {
    expect(ratingFromResult({ score: 8, maxScore: 10, attemptNo: 1 }).rating).toBe(3)
    expect(ratingFromResult({ score: 7.9, maxScore: 10, attemptNo: 1 }).rating).toBe(2)
    expect(ratingFromResult({ score: 5, maxScore: 10, attemptNo: 1 }).rating).toBe(2)
    expect(ratingFromResult({ score: 4.9, maxScore: 10, attemptNo: 1 }).rating).toBe(1)
    expect(ratingFromResult({ score: 0, maxScore: 0, attemptNo: 1 }).rating).toBe(1)
  })
  it("never derives easy and flags sure-but-wrong", () => {
    expect(ratingFromResult({ score: 0, maxScore: 1, attemptNo: 2, confidence: "sure" })).toEqual({
      rating: 1,
      overconfident: true,
    })
    expect(
      ratingFromResult({ score: 0, maxScore: 1, attemptNo: 2, confidence: "unsure" }).overconfident
    ).toBe(false)
    expect(
      ratingFromResult({ score: 1, maxScore: 1, attemptNo: 1, confidence: "sure" }).overconfident
    ).toBe(false)
  })
})

describe("status and format mapping", () => {
  it("collapses extraction status", () => {
    expect(toConceptMaterialStatus("pending")).toBe("uploaded")
    expect(toConceptMaterialStatus("embedding")).toBe("processing")
    expect(toConceptMaterialStatus("summarizing")).toBe("processing")
    expect(toConceptMaterialStatus("ready")).toBe("mapped")
    expect(toConceptMaterialStatus("skipped")).toBe("mapped")
    expect(toConceptMaterialStatus("failed")).toBe("failed")
  })
  it("derives an exam format only where unambiguous", () => {
    expect(examFormatFromGoalType("oral_exam")).toBe("oral")
    expect(examFormatFromGoalType("term_paper")).toBe("essay")
    expect(examFormatFromGoalType("exam")).toBeNull()
  })
  it("knows leaf chunks", () => {
    expect(isLeafChunk(0)).toBe(true)
    expect(isLeafChunk(1)).toBe(false)
  })
})

describe("makeLocator", () => {
  it("labels single positions and ranges", () => {
    expect(makeLocator("slide", 12)).toEqual({ kind: "slide", start: 12, label: "slide 12" })
    expect(makeLocator("page", 4, 5)).toEqual({ kind: "page", start: 4, end: 5, label: "pp. 4–5" })
    expect(makeLocator("page", 4, 4).label).toBe("p. 4")
    expect(makeLocator("line", 10, 20).label).toBe("lines 10–20")
    expect(makeLocator("timestamp", 750).label).toBe("12:30")
    expect(makeLocator("timestamp", 3723, 3730).label).toBe("1:02:03–1:02:10")
  })
})

describe("legacy mapping", () => {
  it("round-trips legacy refs", () => {
    expect(legacyRef("flashcard", "abc")).toBe("flashcard:abc")
    expect(parseLegacyRef("question:x:y")).toEqual({ source: "question", id: "x:y" })
    expect(parseLegacyRef("nope:1")).toBeNull()
    expect(parseLegacyRef("flashcard")).toBeNull()
  })

  it("copies FSRS fields unchanged", () => {
    const card = {
      id: "c",
      front: "f",
      due: new Date("2026-12-01T00:00:00Z"),
      stability: 1.5,
      difficulty: 6,
      elapsedDays: 2,
      scheduledDays: 3,
      learningSteps: 1,
      reps: 4,
      lapses: 1,
      state: 2,
      lastReview: null,
    }
    const state = memoryStateFromFlashcard(card)
    expect(state).toEqual({
      due: card.due,
      stability: 1.5,
      difficulty: 6,
      elapsedDays: 2,
      scheduledDays: 3,
      learningSteps: 1,
      reps: 4,
      lapses: 1,
      state: 2,
      lastReview: null,
    })
    expect(state).not.toHaveProperty("id")
  })

  it("maps cards and questions to payloads", () => {
    expect(legacyCardPayload({ front: "Q", back: "A" })).toEqual({ front: "Q", back: "A" })
    const mc = legacyQuestionPayload({
      id: "q1",
      kind: "multiple_choice",
      prompt: "Pick",
      options: ["a", "b", "c"],
      correctIndex: 1,
      referenceAnswer: null,
      explanation: "because",
    })
    expect(mc.block).toMatchObject({
      type: "choice",
      correct: ["1"],
      options: [
        { id: "0", text: "a" },
        { id: "1", text: "b" },
        { id: "2", text: "c" },
      ],
    })
    expect(mc.explanation).toBe("because")
    const ft = legacyQuestionPayload({
      id: "q2",
      kind: "free_text",
      prompt: "Explain",
      options: null,
      correctIndex: null,
      referenceAnswer: "Ref",
      explanation: null,
    })
    expect(ft.block).toMatchObject({
      type: "short_answer",
      rubric: [{ id: "r1", text: "Ref", points: 1 }],
    })
    expect(ft).not.toHaveProperty("explanation")
  })
})
