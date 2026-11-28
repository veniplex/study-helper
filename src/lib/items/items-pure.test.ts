import { describe, expect, it } from "vitest"
import { checkCardRules, checkCardSchema, isYesNoCard, listEntries } from "./card-rules"
import { allowedCardTypes, allowedForms, describeCorrectAnswer, formsBlock, FORM_REFERENCE, ITEM_BLOCK_TYPES } from "./forms"
import { levelTargets, missingByLevel, planSlots, questionTarget, cardTarget } from "./mix"
import { failedRecord, passedRecord, screenCandidates, runCodeStages, type ItemCandidate } from "./pipeline"
import { checkQuestion, checkQuestionKeys, finalizeQuestionBlock } from "./question-checks"
import { embedText, groundingStatement, itemKey, itemPromptText } from "./text"
import { KNOWLEDGE_TYPES, COGNITIVE_LEVELS } from "@/lib/model"
import type { LufBlock, LufSource } from "@/lib/luf"

const src: LufSource = { chunk_id: "c1", material_id: "m1", locator: "slide 1" }
const ctxFor = (level: "recall" | "understand" | "apply" = "recall") => ({ elementId: "e1", level, sources: [src], tagToSource: new Map([["C1", src]]) })

const choice = (over: Record<string, unknown> = {}) => ({
  type: "choice",
  prompt: "Which unit measures current?",
  options: [{ id: "a", text: "volt" }, { id: "b", text: "ampere" }, { id: "c", text: "ohm" }],
  correct: ["b"],
  feedback: { correct: "Current is measured in amperes.", wrong: "Check the units of the quantities." },
  ...over,
})

describe("level mix arithmetic", () => {
  it("splits any total over 30/40/30 and always adds up", () => {
    expect(levelTargets(10)).toEqual({ recall: 3, understand: 4, apply: 3 })
    expect(levelTargets(20)).toEqual({ recall: 6, understand: 8, apply: 6 })
    for (let n = 0; n <= 60; n++) {
      const t = levelTargets(n)
      expect(t.recall + t.understand + t.apply).toBe(n)
      // Never further than one from the exact share.
      expect(Math.abs(t.recall - 0.3 * n)).toBeLessThan(1)
      expect(Math.abs(t.understand - 0.4 * n)).toBeLessThan(1)
      expect(Math.abs(t.apply - 0.3 * n)).toBeLessThan(1)
    }
  })

  it("normalises a custom mix and falls back to thirds for an empty one", () => {
    expect(levelTargets(10, { recall: 1, understand: 1, apply: 0 })).toEqual({ recall: 5, understand: 5, apply: 0 })
    const thirds = levelTargets(9, { recall: 0, understand: 0, apply: 0 })
    expect(thirds).toEqual({ recall: 3, understand: 3, apply: 3 })
  })

  it("questionTarget is 1.5 per element within 3..30; cardTarget is 2 for a long statement", () => {
    expect([0, 1, 2, 4, 5, 10, 40].map(questionTarget)).toEqual([0, 3, 3, 6, 8, 15, 30])
    expect(cardTarget("short")).toBe(1)
    expect(cardTarget("x".repeat(300))).toBe(2)
  })

  it("missing counts are target minus existing, never negative", () => {
    expect(missingByLevel({ recall: 3, understand: 4, apply: 3 }, { recall: 5, understand: 1 })).toEqual({ recall: 0, understand: 3, apply: 3 })
  })

  it("planSlots spreads slots evenly over elements, gives hard elements the higher levels and is deterministic", () => {
    const elements = [
      { id: "a", type: "fact" as const, difficulty: 1 },
      { id: "b", type: "principle" as const, difficulty: 3 },
      { id: "c", type: "case" as const, difficulty: 5 },
    ]
    const missing = { recall: 3, understand: 4, apply: 2 }
    const slots = planSlots({ elements, existing: new Map(), missing })
    expect(slots).toHaveLength(9)
    expect(planSlots({ elements, existing: new Map(), missing })).toEqual(slots)
    const per = (id: string) => slots.filter((s) => s.elementId === id).length
    expect([per("a"), per("b"), per("c")]).toEqual([3, 3, 3])
    for (const l of COGNITIVE_LEVELS) expect(slots.filter((s) => s.level === l)).toHaveLength(missing[l])
    // The easiest element's first slot is a recall question, the hardest element never only recall.
    expect(slots.filter((s) => s.elementId === "c").some((s) => s.level !== "recall")).toBe(true)
    expect(new Set(slots.map((s) => s.key)).size).toBe(9)
  })

  it("planSlots prefers elements with fewer existing questions and returns nothing when nothing is missing", () => {
    const elements = [
      { id: "a", type: "fact" as const, difficulty: 2 },
      { id: "b", type: "fact" as const, difficulty: 2 },
    ]
    const slots = planSlots({ elements, existing: new Map([["a", 3]]), missing: { recall: 2, understand: 0, apply: 0 } })
    expect(slots.map((s) => s.elementId)).toEqual(["b", "b"])
    expect(planSlots({ elements, existing: new Map(), missing: { recall: 0, understand: 0, apply: 0 } })).toEqual([])
    expect(planSlots({ elements: [], existing: new Map(), missing: { recall: 2, understand: 0, apply: 0 } })).toEqual([])
  })
})

describe("forms by knowledge type", () => {
  it("offers at least one form per type and level, only item forms with a reference", () => {
    for (const t of KNOWLEDGE_TYPES) {
      for (const l of COGNITIVE_LEVELS) {
        const forms = allowedForms(t, l, { notations: ["code"] })
        expect(forms.length).toBeGreaterThan(0)
        for (const f of forms) expect(ITEM_BLOCK_TYPES).toContain(f)
      }
    }
    for (const f of ITEM_BLOCK_TYPES) expect(FORM_REFERENCE[f]).toContain(`"type":"${f}"`)
  })

  it("maps knowledge types to the best-practice forms of the concept", () => {
    expect(allowedForms("fact", "recall")).toContain("cloze")
    expect(allowedForms("structure", "recall")).toEqual(expect.arrayContaining(["order", "table_fill"]))
    expect(allowedForms("principle", "apply")).toContain("numeric")
    expect(allowedForms("case", "apply")[0]).toBe("long_answer")
  })

  it("code_answer needs a code course; the exam format bends the list", () => {
    expect(allowedForms("production", "apply")).not.toContain("code_answer")
    expect(allowedForms("production", "apply", { notations: ["code"] })).toContain("code_answer")
    expect(allowedForms("concept", "understand", { examFormat: "multiple_choice" }).every((f) => ["choice", "categorize"].includes(f))).toBe(true)
    expect(allowedForms("concept", "understand", { examFormat: "essay" })).toEqual(["short_answer"])
    // Recall stays as it is for an essay exam, and an empty filter never empties the list.
    expect(allowedForms("fact", "recall", { examFormat: "essay" })).toEqual(allowedForms("fact", "recall"))
    expect(allowedForms("production", "apply", { examFormat: "multiple_choice" }).length).toBeGreaterThan(0)
  })

  it("card types per knowledge type and a forms block with only the requested forms", () => {
    expect(allowedCardTypes("procedure")).toContain("step")
    const block = formsBlock(["choice", "choice", "numeric"])
    expect(block.split("\n")).toHaveLength(2)
    expect(block).not.toContain("true_false")
  })

  it("describes the key of every closed form in words", () => {
    expect(describeCorrectAnswer(choice() as unknown as LufBlock)).toBe("ampere")
    expect(describeCorrectAnswer({ type: "numeric", answer: 12.5, unit: "kg" } as unknown as LufBlock)).toBe("12.5 kg")
    expect(describeCorrectAnswer({ type: "order", items: [{ id: "x", text: "First" }, { id: "y", text: "Second" }], correct_order: ["y", "x"] } as unknown as LufBlock)).toBe("Second > First")
    expect(describeCorrectAnswer({ type: "cloze", template: "A {{g1}} B", gaps: { g1: { accept: ["mid"] } } } as unknown as LufBlock)).toBe("A mid B")
    expect(describeCorrectAnswer({ type: "short_answer", rubric: [{ id: "r1", text: "States X", points: 1 }] } as unknown as LufBlock)).toBe("States X")
  })
})

describe("card checks (stages 1 and 3)", () => {
  it("accepts an atomic card", () => {
    expect(checkCardSchema({ front: "What does X mean?", back: "Y.", cardType: "definition" }).ok).toBe(true)
    expect(checkCardRules({ front: "What does X mean?", back: "Y." })).toEqual([])
  })

  it("schema: unknown type, empty back, over-long front", () => {
    expect(checkCardSchema({ front: "What?", back: "x", cardType: "essay" }).ok).toBe(false)
    expect(checkCardSchema({ front: "What does X mean?", back: " ", cardType: "fact" }).ok).toBe(false)
    const r = checkCardSchema({ front: "q".repeat(400), back: "x", cardType: "fact" })
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.issues[0]?.code).toBe("limit_exceeded")
  })

  it("rejects yes/no fronts and answers in several languages, but not wh-questions or either-or questions", () => {
    expect(isYesNoCard("Is demand elastic?", "Yes.")).toBe(true)
    expect(isYesNoCard("Is demand always elastic?", "It depends on substitutes.")).toBe(true)
    expect(isYesNoCard("Ist der Vertrag formfrei?", "Ja")).toBe(true)
    expect(isYesNoCard("Does the price rise or fall?", "It falls.")).toBe(false)
    expect(isYesNoCard("What is elasticity?", "A ratio.")).toBe(false)
    expect(isYesNoCard("Which unit is used?", "Ampere")).toBe(false)
    expect(isYesNoCard("What happens to price?", "No change")).toBe(false)
    expect(isYesNoCard("What follows?", "Yes, because of X")).toBe(true)
    expect(checkCardRules({ front: "Is demand elastic?", back: "Yes" }).map((i) => i.code)).toContain("yes_no")
  })

  it("rejects lists longer than five entries but accepts five", () => {
    expect(listEntries("- a\n- b\n- c")).toBe(3)
    expect(listEntries("one, two, three, four, five, six, seven")).toBe(7)
    expect(listEntries("A sentence that has, a comma, but is long enough to not be a list at all.")).toBe(0)
    const six = checkCardRules({ front: "Name the planets.", back: "A, B, C, D, E, F" })
    expect(six.map((i) => i.code)).toContain("list_too_long")
    expect(checkCardRules({ front: "Name the primary colours.", back: "- red\n- yellow\n- blue" })).toEqual([])
  })

  it("rejects several questions, long backs, the answer in the front, HTML and LaTeX without the notation", () => {
    expect(checkCardRules({ front: "What is X? And why?", back: "Y" }).map((i) => i.code)).toContain("several_questions")
    expect(checkCardRules({ front: "What is X?", back: "word ".repeat(70) }).map((i) => i.code)).toContain("back_too_long")
    expect(checkCardRules({ front: "What is X?", back: "One. Two. Three. Four." }).map((i) => i.code)).toContain("back_too_many_sentences")
    expect(checkCardRules({ front: "The ampere measures electric current, right?", back: "ampere measures electric current" }).map((i) => i.code)).toContain("answer_in_front")
    expect(checkCardRules({ front: "Complete: the ___ measures current.", back: "ampere" })).toEqual([])
    expect(checkCardRules({ front: "What is X?", back: "<b>Y</b>" }).map((i) => i.code)).toContain("html")
    expect(checkCardRules({ front: "Formula?", back: "$\\frac{a}{b}$" }).map((i) => i.code)).toContain("latex_not_enabled")
    expect(checkCardRules({ front: "Formula?", back: "$\\frac{a}{b}$" }, { notations: ["latex"] })).toEqual([])
    expect(checkCardRules({ front: "Price?", back: "It costs $5 and $6." })).toEqual([])
  })
})

describe("question checks (stages 1 and 2)", () => {
  const final = (raw: unknown) => finalizeQuestionBlock(raw, ctxFor())

  it("finalizeQuestionBlock sets what code owns and resolves rubric tags", () => {
    const b = finalizeQuestionBlock(
      { type: "short_answer", id: "model-id", scored: false, prompt: "Explain.", rubric: [{ id: "r1", text: "X", points: 2, sources: [{ tag: "C1" }] }, { id: "r2", text: "Y", points: 1 }] },
      ctxFor("understand")
    ) as Record<string, unknown> & { rubric: { sources: LufSource[] }[] }
    expect(b).toMatchObject({ id: "q", scored: true, level: "understand", knowledge_element_id: "e1", sources: [src] })
    expect(b.rubric[0]?.sources).toEqual([src])
    // A criterion without usable tags falls back to the question's sources.
    expect(b.rubric[1]?.sources).toEqual([src])
  })

  it("a good block passes both stages", () => {
    const r = checkQuestion(final(choice()))
    expect(r.stage).toBeNull()
  })

  it("stage 1: unknown type, unknown property, missing field, form not allowed for the slot", () => {
    expect(checkQuestion(final({ type: "slider", bind: "x", min: 0, max: 1, step: 1, label: "x" }))).toMatchObject({ stage: "schema" })
    const unknownProp = checkQuestion(final(choice({ colour: "red" })))
    expect(unknownProp).toMatchObject({ stage: "schema" })
    if (unknownProp.stage) expect(unknownProp.issues.map((i) => i.code)).toContain("unknown_property")
    expect(checkQuestion(final(choice({ prompt: undefined })))).toMatchObject({ stage: "schema" })
    const notAllowed = checkQuestion(final(choice()), { allowedForms: ["cloze"] })
    expect(notAllowed).toMatchObject({ stage: "schema" })
    if (notAllowed.stage) expect(notAllowed.issues[0]?.code).toBe("form_not_allowed")
  })

  it("stage 2: key not among the options, every option correct, order that is no permutation, empty accept", () => {
    const wrongKey = checkQuestion(final(choice({ correct: ["z"] })))
    expect(wrongKey).toMatchObject({ stage: "answer_keys" })
    if (wrongKey.stage) expect(wrongKey.issues.map((i) => i.code)).toContain("correct_not_in_options")
    expect(checkQuestion(final(choice({ correct: ["a", "b", "c"], multiple: true })))).toMatchObject({ stage: "answer_keys" })
    const order = checkQuestion(final({ type: "order", prompt: "Order.", items: [{ id: "a", text: "1" }, { id: "b", text: "2" }, { id: "c", text: "3" }], correct_order: ["a", "b"], feedback: { correct: "c", wrong: "w" } }))
    expect(order).toMatchObject({ stage: "answer_keys" })
    const cloze = checkQuestion(final({ type: "cloze", template: "A {{g1}} B {{g2}}", gaps: { g1: { accept: ["x"] } }, feedback: { correct: "c", wrong: "w" } }))
    expect(cloze).toMatchObject({ stage: "answer_keys" })
    if (cloze.stage) expect(cloze.issues.map((i) => i.code)).toContain("cloze_gap_undefined")
  })

  it("stand-alone rules: feedback, three options, no none-of-the-above, mixed true/false verdicts, rubric sources", () => {
    const codes = (b: unknown) => {
      const r = checkQuestion(final(b))
      return r.stage ? r.issues.map((i) => i.code) : []
    }
    expect(codes(choice({ feedback: undefined }))).toContain("feedback_missing")
    expect(codes(choice({ options: [{ id: "a", text: "volt" }, { id: "b", text: "ampere" }] }))).toContain("too_few_options")
    expect(codes(choice({ options: [{ id: "a", text: "volt" }, { id: "b", text: "ampere" }, { id: "c", text: "None of the above" }] }))).toContain("none_of_the_above")
    expect(codes(choice({ options: [{ id: "a", text: "Volt" }, { id: "b", text: "ampere" }, { id: "c", text: "volt" }] }))).toContain("duplicate_options")
    const tf = { type: "true_false", prompt: "Judge.", statements: [{ id: "s1", text: "A", correct: true }, { id: "s2", text: "B", correct: true }], feedback: { correct: "c", wrong: "w" } }
    expect(codes(tf)).toContain("one_sided_statements")
    expect(codes({ type: "short_answer", prompt: "Explain.", rubric: [{ id: "r1", text: "X", points: 2 }], feedback: { correct: "c", wrong: "w" } })).toContain("rubric_too_short")
    expect(checkQuestionKeys(final(choice()) as unknown as LufBlock)).toEqual([])
  })

  it("every form of the reference has a valid example that passes (schema and keys)", () => {
    const fb = { correct: "c", wrong: "w" }
    const blocks: Record<string, unknown> = {
      choice: choice(),
      true_false: { type: "true_false", prompt: "J.", statements: [{ id: "s1", text: "A", correct: true }, { id: "s2", text: "B", correct: false }], feedback: fb },
      cloze: { type: "cloze", template: "A {{g1}}", gaps: { g1: { accept: ["x"] } }, feedback: fb },
      numeric: { type: "numeric", prompt: "N?", answer: 12.5, tolerance: 0.5, unit: "kg", feedback: fb },
      order: { type: "order", prompt: "O.", items: [{ id: "a", text: "1" }, { id: "b", text: "2" }, { id: "c", text: "3" }], correct_order: ["b", "a", "c"], feedback: fb },
      match: { type: "match", prompt: "M.", left: [{ id: "l1", text: "a" }, { id: "l2", text: "b" }], right: [{ id: "r1", text: "c" }, { id: "r2", text: "d" }], pairs: [{ left: "l1", right: "r2" }, { left: "l2", right: "r1" }], feedback: fb },
      categorize: { type: "categorize", prompt: "C.", buckets: [{ id: "b1", text: "x" }, { id: "b2", text: "y" }], items: [{ id: "i1", text: "a", bucket: "b1" }, { id: "i2", text: "b", bucket: "b2" }], feedback: fb },
      table_fill: { type: "table_fill", prompt: "T.", columns: ["A", "B"], rows: [["shown", ""], ["s", "s"]], blanks: [{ id: "x1", row: 0, col: 1, accept: ["ans"] }], feedback: fb },
      timeline: { type: "timeline", prompt: "T.", events: [{ id: "e1", text: "a" }, { id: "e2", text: "b" }], correct_order: ["e2", "e1"], feedback: fb },
      short_answer: { type: "short_answer", prompt: "S.", rubric: [{ id: "r1", text: "X", points: 2 }, { id: "r2", text: "Y", points: 1 }], feedback: fb },
      long_answer: { type: "long_answer", prompt: "L.", rubric: [{ id: "r1", text: "X", points: 2 }, { id: "r2", text: "Y", points: 1 }], feedback: fb },
      code_answer: { type: "code_answer", prompt: "K.", language: "python", rubric: [{ id: "r1", text: "X", points: 2 }, { id: "r2", text: "Y", points: 1 }], feedback: fb },
    }
    for (const t of ITEM_BLOCK_TYPES) {
      const r = checkQuestion(final(blocks[t]))
      expect(r, t).toMatchObject({ stage: null })
    }
  })
})

describe("text views", () => {
  it("builds the grounding statement from the back of a card and the key plus feedback of a question", () => {
    expect(groundingStatement("card", { front: "What is X?", back: "A thing." })).toBe('The answer to "What is X?" is: A thing.')
    const q = { block: choice(), explanation: "Because." }
    const s = groundingStatement("question", q)
    expect(s).toContain("ampere")
    expect(s).toContain("Current is measured in amperes.")
    expect(s).toContain("Because.")
    const open = groundingStatement("question", { block: { type: "short_answer", prompt: "Explain.", rubric: [{ id: "r1", text: "States X", points: 1 }] } })
    expect(open).toContain("A good answer")
  })

  it("is tolerant of legacy and broken payloads", () => {
    expect(itemPromptText("question", { nope: true })).toBe("")
    expect(itemKey("card", null)).toBe("")
    expect(embedText("card", { front: "Q", back: "A" })).toBe("Q\nA")
    expect(itemKey("card", { front: "What  IS X?!" })).toBe("what is x")
  })
})

describe("screenCandidates: code stages with one repair round", () => {
  const card = (key: string, front: string, back = "A thing.", cardType = "fact"): ItemCandidate => ({
    key,
    kind: "card",
    elementIds: ["e1"],
    level: "recall",
    payload: { front, back, cardType },
    sourceChunkIds: ["c1"],
  })

  it("passes good cards without a repair call", async () => {
    let calls = 0
    const out = await screenCandidates([card("a", "What is X?")], {
      repair: async () => {
        calls++
        return { ok: true, candidates: [], usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0, calls: 0 } }
      },
    })
    expect(out.passed).toHaveLength(1)
    expect(out.repairs).toBe(0)
    expect(calls).toBe(0)
  })

  it("fail -> repair -> pass: only the failing card is repaired, matched by key", async () => {
    const seen: string[][] = []
    const out = await screenCandidates([card("a", "What is X?"), card("b", "Is X a thing?", "Yes")], {
      repair: async (failures) => {
        seen.push(failures.map((f) => `${f.candidate.key}:${f.failure.stage}`))
        return { ok: true, candidates: [card("b", "What kind of thing is X?")], usage: { inputTokens: 5, outputTokens: 5, totalTokens: 10, calls: 1 } }
      },
    })
    expect(seen).toEqual([["b:card_rules"]])
    expect(out.passed.map((p) => [p.candidate.key, p.repaired])).toEqual([["a", false], ["b", true]])
    expect(out.failed).toEqual([])
    expect(out.repairs).toBe(1)
    expect(out.usage.totalTokens).toBe(10)
  })

  it("double failure is final and is not repaired a second time", async () => {
    let calls = 0
    const out = await screenCandidates([card("b", "Is X a thing?", "Yes")], {
      repair: async () => {
        calls++
        return { ok: true, candidates: [card("b", "Is it still?", "No")], usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0, calls: 1 } }
      },
    })
    expect(calls).toBe(1)
    expect(out.passed).toEqual([])
    expect(out.failed).toHaveLength(1)
    expect(out.failed[0]).toMatchObject({ repaired: true, failure: { stage: "card_rules" } })
  })

  it("a repair call that fails leaves the failures; a budget stop is reported", async () => {
    const failing = [card("b", "Is X a thing?", "Yes")]
    const soft = await screenCandidates(failing, {
      repair: async () => ({ ok: false, error: { kind: "unavailable", message: "x" }, usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0, calls: 1 } }),
    })
    expect(soft.failed).toHaveLength(1)
    expect(soft.error).toBeUndefined()
    const budget = await screenCandidates(failing, {
      repair: async () => ({ ok: false, error: { kind: "budget_exceeded", message: "x", scope: "daily" }, usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0, calls: 0 } }),
    })
    expect(budget.error?.kind).toBe("budget_exceeded")
  })

  it("no repair function: failures stay", async () => {
    const out = await screenCandidates([card("b", "Is X a thing?", "Yes")], {})
    expect(out.failed).toHaveLength(1)
    expect(out.repairs).toBe(0)
  })

  it("a question runs stages 1 and 2 and records them", () => {
    const good = runCodeStages({ key: "S1", kind: "question", elementIds: ["e1"], level: "recall", payload: finalizeQuestionBlock(choice(), ctxFor()), explanation: "Why.", sourceChunkIds: ["c1"] })
    expect(good.ok).toBe(true)
    if (good.ok) {
      expect(good.checks.map((c) => c.check)).toEqual(["schema", "answer_keys"])
      expect(good.payload).toMatchObject({ explanation: "Why.", meta: { form: "choice" } })
    }
    const bad = runCodeStages({ key: "S1", kind: "question", elementIds: ["e1"], level: "recall", payload: finalizeQuestionBlock(choice({ correct: ["z"] }), ctxFor()), sourceChunkIds: ["c1"] })
    expect(bad.ok).toBe(false)
    if (!bad.ok) {
      expect(bad.failure.stage).toBe("answer_keys")
      expect(bad.checks.at(-1)).toMatchObject({ check: "answer_keys", ok: false })
    }
  })

  it("validation records carry the stage, reason, retryable flag and the unverified marker", () => {
    const fail = failedRecord({ stage: "blind_solve", reason: "x".repeat(900), checks: [], repairs: 1, retryable: true, generatedBy: "F07@1" })
    expect(fail).toMatchObject({ passed: false, failedStage: "blind_solve", retryable: true, repairs: 1, generatedBy: "F07@1" })
    expect(fail.reason).toHaveLength(600)
    const pass = passedRecord({ checks: [{ check: "schema", ok: true }], repairs: 0, unverified: true })
    expect(pass).toMatchObject({ passed: true, unverified: true })
    expect(passedRecord({ checks: [], repairs: 0 }).unverified).toBeUndefined()
  })
})
