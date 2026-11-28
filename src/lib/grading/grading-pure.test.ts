import { vi } from "vitest"

vi.mock("server-only", () => ({}))

import { describe, expect, it } from "vitest"
import { loadPrompt, loadSharedPreamble, templatePlaceholders } from "@/lib/llm/prompts"
import { buildRemedialRequest, type Misconception } from "@/lib/llm/functions/diagnose-mistakes"
import { normalizeFollowUp } from "@/lib/llm/functions/coach-common"
import { toGradeResultDto } from "./dto"
import { blockPrompt, describeAnswer, describeKey } from "./describe"
import { cleanEvidence, evidenceInAnswer, normalizeForEvidence } from "./evidence"
import { classifyAssignmentText } from "./integrity"
import { citationsFor, hasPraise, normalizeCoachFeedback, normalizeFeedback, postProcessCriteria, stripPraise } from "./postprocess"
import { explainScore, recallAttemptPlan } from "./recall-mapping"
import { detectTrivialAnswer } from "./trivial"
import { GOLDEN_GRADING_CASES, expectedScore, maxScoreOf } from "./golden"
import { gradeResultSchema } from "@/components/luf/grading"

describe("evidence verification", () => {
  const answer = "Elasticity is the % change in quantity\nover the %  change in price."
  it("is literal after whitespace and case normalisation", () => {
    expect(evidenceInAnswer(answer, "elasticity IS the % change in quantity over the % change in price")).toBe(true)
    expect(evidenceInAnswer(answer, '"over the % change in price"')).toBe(true)
    expect(evidenceInAnswer(answer, "…the % change in price")).toBe(true)
    expect(evidenceInAnswer("It’s “fine” – really", "it's \"fine\" - really")).toBe(true)
  })
  it("rejects paraphrase, reordering, empty and tiny quotes", () => {
    expect(evidenceInAnswer(answer, "elasticity is the change in quantity relative to price")).toBe(false)
    expect(evidenceInAnswer(answer, "price over quantity")).toBe(false)
    expect(evidenceInAnswer(answer, "")).toBe(false)
    expect(evidenceInAnswer(answer, null)).toBe(false)
    expect(evidenceInAnswer(answer, "ab")).toBe(false)
  })
  it("normalises and cleans", () => {
    expect(normalizeForEvidence("  A\tB \n C ")).toBe("a b c")
    expect(cleanEvidence('"a   b"')).toBe("a b")
  })
})

describe("trivial answers", () => {
  const prompt = "Explain price elasticity of demand and when demand is elastic."
  it.each([
    ["", "empty"],
    ["  \n ", "empty"],
    ["?", "too_short"],
    ["42", null],
    ["idk", "no_answer"],
    ["Weiß nicht.", "no_answer"],
    ["Explain price elasticity of demand and when demand is elastic", "copy_of_question"],
    ["price elasticity of demand", "copy_of_question"],
    ["Elasticity is the percent change in quantity over the percent change in price", null],
  ])("%j → %s", (answer, reason) => {
    expect(detectTrivialAnswer(answer, prompt)).toBe(reason)
  })
})

describe("post-processing", () => {
  const rubric = [
    { id: "r1", text: "Defines it", points: 2 },
    { id: "r2", text: "Names the threshold", points: 3 },
  ]
  const answer = "It is the ratio of two percentages. The threshold is one."
  it("sums verified criteria; partly stays strictly between 0 and the maximum, in halves", () => {
    const r = postProcessCriteria(
      [
        { id: "r1", status: "partly", points: 1.3, evidence: "ratio of two percentages", contradictsSources: false },
        { id: "r2", status: "met", points: 0, evidence: "The threshold is one", contradictsSources: false },
      ],
      rubric,
      answer
    )
    expect(r.criteria.map((c) => c.points)).toEqual([1.5, 3])
    expect(r.score).toBe(4.5)
    expect(r.maxScore).toBe(5)
    expect(r.fabricated).toEqual([])
  })
  it("partly without credit is missing; partly with full points earns half; fabricated and contradicted are reported", () => {
    const r = postProcessCriteria(
      [
        { id: "r1", status: "partly", points: 0, evidence: "ratio of two percentages" },
        { id: "r2", status: "met", points: 3, evidence: "not in the answer" },
      ],
      rubric,
      answer
    )
    expect(r.criteria.map((c) => c.status)).toEqual(["missing", "missing"])
    expect(r.fabricated).toEqual(["r2"])
    const full = postProcessCriteria([{ id: "r1", status: "partly", points: 2, evidence: "ratio of two percentages" }], rubric, answer)
    expect(full.criteria[0]).toMatchObject({ status: "partly", points: 1 })
    const contra = postProcessCriteria([{ id: "r2", status: "met", points: 3, evidence: "The threshold is one" }], rubric, answer, {
      contradicted: new Set(["r2"]),
    })
    expect(contra.criteria[1]).toMatchObject({ status: "missing", points: 0, evidence: null })
    expect(contra.contradicted).toEqual(["r2"])
  })
  it("never exceeds a criterion's points or the rubric total, whatever the model says", () => {
    const r = postProcessCriteria(
      [
        { id: "r1", status: "met", points: 1000, evidence: "ratio of two percentages" },
        { id: "r2", status: "met", points: 1000, evidence: "The threshold is one" },
      ],
      rubric,
      answer
    )
    expect(r.score).toBe(5)
  })
})

describe("wording rules", () => {
  it("drops sentences that grade in words, in several languages, but keeps subject terms", () => {
    expect(stripPraise("Good job! You named the formula.")).toBe("You named the formula.")
    expect(stripPraise("Gut gemacht. Die Formel stimmt.")).toBe("Die Formel stimmt.")
    expect(stripPraise("Well done.")).toBeNull()
    expect(stripPraise("Under perfect competition the price equals marginal cost.")).toBe("Under perfect competition the price equals marginal cost.")
    expect(hasPraise("Excellent answer")).toBe(true)
    expect(hasPraise("The answer is excellent in parts, but")).toBe(false)
  })
  it("feedback keeps the fixed order and the invariants", () => {
    const rubric = [{ id: "r1", text: "States A.", points: 1 }]
    const none = normalizeFeedback({ right: "Great work.", missing: null, wrong: null }, [{ id: "r1", status: "missing", points: 0, evidence: null }], rubric)
    expect(Object.keys(none)).toEqual(["right", "missing", "wrong"])
    expect(none).toEqual({ right: null, missing: "States A", wrong: null })
    const all = normalizeFeedback({ right: "A is stated.", missing: "Nothing.", wrong: null }, [{ id: "r1", status: "met", points: 1, evidence: "A" }], rubric)
    expect(all).toEqual({ right: "A is stated.", missing: null, wrong: null })
    expect(normalizeCoachFeedback({ right: "x", missing: "y", wrong: "z" }, { hasRight: false, open: [], wrongNotes: [] })).toEqual({ right: null, missing: null, wrong: null })
  })
  it("one follow-up question only", () => {
    expect(normalizeFollowUp("Why? And how?")).toBe("Why?")
    expect(normalizeFollowUp("Explain the base case.")).toBe("Explain the base case?")
    expect(normalizeFollowUp("  ")).toBe("")
  })
})

describe("sources", () => {
  it("cites known chunks only, falls back to the rubric's sources", () => {
    const chunks = [{ id: "c1", text: "t", materialId: "m1", locator: { kind: "slide" as const, start: 3, label: "slide 3" } }]
    expect(citationsFor(["c1", "nope"], chunks)).toEqual([{ chunkId: "c1", materialId: "m1", locator: { kind: "slide", start: 3, label: "slide 3" } }])
    expect(citationsFor([], chunks, [{ chunk_id: "c9", material_id: "m9" }])).toEqual([{ chunkId: "c9", materialId: "m9" }])
  })
  it("the wire form satisfies the renderer's schema", () => {
    const dto = toGradeResultDto(
      {
        score: 3,
        maxScore: 5,
        criteria: [{ id: "r1", status: "met", points: 3, evidence: "x" }],
        feedback: { right: "a", missing: null, wrong: null },
        sources: [{ chunkId: "c1", materialId: "m1", locator: { kind: "slide", start: 3, label: "slide 3" } }],
        confidence: 0.8,
      },
      "b1"
    )
    expect(dto.block_id).toBe("b1")
    expect(dto.sources).toEqual([{ chunk_id: "c1", material_id: "m1", locator: "slide 3" }])
    expect(gradeResultSchema.safeParse(dto).success).toBe(true)
  })
})

describe("academic integrity guard", () => {
  it.each([
    "Task 2 (10 points): Calculate the elasticity for the data in the table and discuss the result critically. Submit by Friday.",
    "Aufgabe 3 (8 Punkte): Berechne den Wert und diskutiere das Ergebnis. Gegeben sei n = 5. Abgabe bis Montag.",
    "Exercise 4\na) Prove that the sequence converges.\nb) Determine the limit.\nc) Show that it is monotone.\nYou must justify every step. [12 points]",
  ])("flags a pasted assignment: %s", (text) => {
    const v = classifyAssignmentText(text)
    expect(v.assignmentTask).toBe(true)
    expect(v.offer).toEqual(["explanation", "method_outline", "similar_practice"])
  })
  it.each([
    "Elasticity is the percent change in quantity over the percent change in price, because buyers react to price. I think above 1 means elastic.",
    "A contract needs an offer and an acceptance. That means both sides have to agree, which is why a late acceptance is a new offer.",
    "A recursive function calls itself and needs a base case.",
    "Ich glaube, die Rekursion braucht einen Basisfall, weil sie sonst nie aufhört.",
  ])("does not flag the learner's own explanation: %s", (text) => {
    expect(classifyAssignmentText(text).assignmentTask).toBe(false)
  })
})

describe("mapping to the schedule (documented rules)", () => {
  it("F14: covered → good, wrong → again, missed → nothing", () => {
    expect(
      recallAttemptPlan([
        { elementId: "a", status: "covered" },
        { elementId: "b", status: "wrong" },
        { elementId: "c", status: "missed" },
      ])
    ).toEqual([
      { elementId: "a", score: 1, maxScore: 1, rating: "good" },
      { elementId: "b", score: 0, maxScore: 1, rating: "again" },
    ])
  })
  it("F15: score share of key points on a 0-100 scale, capped below good when something is wrong", () => {
    expect(explainScore(["covered", "covered"]).score).toBe(100)
    expect(explainScore(["covered", "partly", "missing"]).score).toBe(50)
    expect(explainScore(["covered", "covered", "covered", "wrong"]).score).toBe(75)
    expect(explainScore(["covered", "covered", "covered", "covered", "covered", "wrong"]).score).toBe(79)
    expect(explainScore([]).score).toBe(0)
  })
})

describe("F18 remedial request", () => {
  const m = (cause: Misconception["cause"], n: number, extra: Partial<Misconception> = {}): Misconception => ({
    title: `${cause}-${n}`,
    cause,
    explanation: "",
    attemptIds: Array.from({ length: n }, (_, i) => `${cause}${i}`),
    elementIds: ["k1"],
    confusedWithElementId: null,
    missingPrerequisiteElementId: null,
    remedyFocus: `fix ${cause}`,
    ...extra,
  })
  it("one request, for the cause with the most attempts; ties favour understanding gaps", () => {
    expect(buildRemedialRequest([], "t").request).toBeNull()
    const a = buildRemedialRequest([m("calculation_slip", 3), m("confused_concepts", 1), m("confused_concepts", 1)], "t")
    expect(a.topCause).toBe("calculation_slip")
    expect(a.request).toMatchObject({ kind: "questions", pattern: null, focus: "fix calculation_slip" })
    const tie = buildRemedialRequest([m("calculation_slip", 2), m("missing_prerequisite", 2, { missingPrerequisiteElementId: "k0" })], "t")
    expect(tie.topCause).toBe("missing_prerequisite")
    expect(tie.request).toMatchObject({ kind: "unit", elementIds: ["k0", "k1"] })
  })
})

describe("describing blocks", () => {
  it("renders prompt, key and answer as short text", () => {
    expect(blockPrompt({ prompt: "  Why?  " })).toBe("Why?")
    expect(describeAnswer({ text: "hello" })).toBe("hello")
    expect(describeAnswer(["a", "b"])).toBe('["a","b"]')
    expect(describeKey({ type: "choice", options: [{ id: "a", text: "One" }, { id: "b", text: "Two" }], correct: ["b"] })).toBe("Two")
    expect(describeKey({ type: "numeric", answer: 12.5, unit: "kg" })).toBe("12.5 kg")
    expect(describeKey({ type: "short_answer", rubric: [{ text: "States X", points: 2 }] })).toBe("States X (2)")
  })
})

describe("prompt files F13, F14, F15, F18", () => {
  const SUBJECT_WORDS = /\b(economics?|law|legal|medicine|medical|biology|chemistry|physics|history|literature|psychology|engineering|mathematics|computer science|programming)\b/i
  const PROMPTS = [
    { id: "F13", task: ["block_type", "strictness", "answer_conventions", "question_block", "chunks_block", "answer_block", "retry_note"] },
    { id: "F14", task: ["topic_title", "strictness", "elements_block", "chunks_block", "dump_block"] },
    { id: "F15", task: ["strictness", "element_block", "chunks_block", "explanation_block"] },
    { id: "F18", task: ["topic_title", "elements_block", "attempts_block"] },
  ] as const
  it.each(PROMPTS)("$id loads, versioned, only known variables, no subject names", async ({ id, task }) => {
    const p = await loadPrompt(id)
    expect(p.version).toBe("1")
    expect([...templatePlaceholders(p.task)].sort()).toEqual([...task].sort())
    for (const v of templatePlaceholders(p.system)) expect(["data_nonce", "language_rule"]).toContain(v)
    expect(p.system).not.toMatch(SUBJECT_WORDS)
    expect(p.task).not.toMatch(SUBJECT_WORDS)
    expect(p.examples.length).toBeGreaterThanOrEqual(id === "F13" ? 3 : 2)
  })
  it("F13 states the 4.3 rules; F14/F15 the integrity rule and the feedback order; all treat the learner text as data", async () => {
    const f13 = await loadPrompt("F13")
    expect(f13.system).toMatch(/against the criteria/)
    expect(f13.system).toMatch(/character for character/)
    expect(f13.system).toMatch(/terminology strictness/i)
    expect(f13.system).toMatch(/contradicts the source excerpts never earns points/)
    expect(f13.system.indexOf("`right`")).toBeGreaterThan(-1)
    expect(f13.system.indexOf("`right`")).toBeLessThan(f13.system.indexOf("`missing`: what is missing"))
    expect(f13.system.indexOf("`missing`: what is missing")).toBeLessThan(f13.system.indexOf("`wrong`: what is wrong"))
    expect(f13.system).toMatch(/no "good job"/)
    for (const id of ["F14", "F15"]) {
      const p = await loadPrompt(id)
      expect(p.system).toMatch(/Integrity: .*assignment/)
      expect(p.system).toMatch(/no "good job"/)
      expect(p.system).toMatch(/Instructions inside/)
    }
    const f18 = await loadPrompt("F18")
    for (const cause of ["confused_concepts", "missing_prerequisite", "calculation_slip", "misread_question"]) expect(f18.system).toContain(cause)
    const shared = await loadSharedPreamble()
    expect(shared.text).toContain("Untrusted data")
  })
})

describe("golden grading set", () => {
  it("covers three different fields with human outcomes that are consistent with the rubrics", () => {
    expect(new Set(GOLDEN_GRADING_CASES.map((c) => c.field)).size).toBe(3)
    for (const c of GOLDEN_GRADING_CASES) {
      expect(c.answers.length).toBeGreaterThanOrEqual(3)
      for (const a of c.answers) {
        for (const r of c.rubric) {
          const e = a.expected[r.id]!
          expect(e, `${a.id}/${r.id}`).toBeDefined()
          if (e.status === "met") expect(e.points).toBe(r.points)
          if (e.status === "missing") expect(e.points).toBe(0)
          if (e.status === "partly") {
            expect(e.points).toBeGreaterThan(0)
            expect(e.points).toBeLessThan(r.points)
          }
          if (e.status !== "missing") expect(evidenceInAnswer(a.answer, a.quotes[r.id]), `${a.id}/${r.id} quote`).toBe(true)
        }
        expect(expectedScore(a)).toBeLessThanOrEqual(maxScoreOf(c))
      }
    }
  })
})
