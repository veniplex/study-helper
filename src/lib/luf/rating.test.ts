import { describe, expect, it } from "vitest"
import { elasticityUnit } from "./examples/elasticity"
import { gasLawUnit } from "./examples/gas-law"
import { PATTERNS, choosePattern, matchPatternSequence, patternsForKnowledgeType } from "./patterns"
import { adjustForConfidence, affectsSchedule, ratingForOutcome, ratingsForUnit } from "./rating"
import { KNOWLEDGE_TYPES, PATTERN_IDS } from "./limits"
import type { InputBlock, LufUnit } from "./types"

const o = (correct: boolean, score: number, maxScore: number, attempts: number) => ({ correct, score, maxScore, attempts })

describe("ratingForOutcome (7.4)", () => {
  it("maps first-attempt correct to good and later-attempt correct to hard", () => {
    expect(ratingForOutcome(o(true, 1, 1, 1))).toBe("good")
    expect(ratingForOutcome(o(true, 1, 1, 2))).toBe("hard")
    expect(ratingForOutcome(o(true, 1, 1, 3))).toBe("hard")
  })
  it("maps wrong after all attempts to again", () => {
    expect(ratingForOutcome(o(false, 0, 1, 2))).toBe("again")
  })
  it("maps partial scores by percent: >= 80 good, 50 to 79 hard, below 50 again", () => {
    expect(ratingForOutcome(o(false, 4, 5, 2))).toBe("good")
    expect(ratingForOutcome(o(false, 0.8, 1, 1))).toBe("good")
    expect(ratingForOutcome(o(false, 3, 5, 2))).toBe("hard")
    expect(ratingForOutcome(o(false, 2, 4, 2))).toBe("hard")
    expect(ratingForOutcome(o(false, 7.9, 10, 1))).toBe("hard")
    expect(ratingForOutcome(o(false, 2, 5, 2))).toBe("again")
    expect(ratingForOutcome(o(false, 0, 0, 1))).toBe("again")
  })
  it("never returns easy", () => {
    for (const correct of [true, false]) for (const attempts of [1, 2, 3]) {
      expect(["again", "hard", "good"]).toContain(ratingForOutcome(o(correct, correct ? 1 : 0, 1, attempts)))
    }
  })
})

describe("confidence", () => {
  it("shortens by one extra step and flags only when sure and wrong", () => {
    expect(adjustForConfidence("again", o(false, 0, 1, 2), "sure")).toEqual({ rating: "again", extraShortenSteps: 1, calibrationFlag: true })
    expect(adjustForConfidence("good", o(true, 1, 1, 1), "sure")).toEqual({ rating: "good", extraShortenSteps: 0, calibrationFlag: false })
    expect(adjustForConfidence("again", o(false, 0, 1, 2), "unsure").extraShortenSteps).toBe(0)
    expect(adjustForConfidence("again", o(false, 0, 1, 2)).calibrationFlag).toBe(false)
  })
})

describe("which blocks affect the schedule", () => {
  const choice = elasticityUnit.steps[1]!.blocks[0] as InputBlock
  it("excludes explore steps and unscored blocks", () => {
    expect(affectsSchedule(choice, "check")).toBe(true)
    expect(affectsSchedule(choice, "explore")).toBe(false)
    expect(affectsSchedule({ ...choice, scored: false }, "check")).toBe(false)
  })
  it("defaults self_explain to unscored and everything else to scored", () => {
    const se = { type: "self_explain" } as InputBlock
    expect(affectsSchedule(se, "reflect")).toBe(false)
    expect(affectsSchedule({ ...se, scored: true }, "reflect")).toBe(true)
  })

  it("rates per knowledge element with the worst block winning and ignores explore-step blocks", () => {
    const u: LufUnit = JSON.parse(JSON.stringify(gasLawUnit))
    // b8 (practice) and b9, b10 (check) are scored; b1..b5 explore have no input blocks
    const r = ratingsForUnit(u, [
      { blockId: "b8", ...o(true, 1, 1, 1) },
      { blockId: "b9", ...o(false, 0, 1, 2), confidence: "sure" },
      { blockId: "b10", ...o(true, 1, 1, 2) },
    ])
    expect(r.unlinkedBlockIds).toEqual([])
    expect(r.elements).toEqual([
      { knowledgeElementId: "ke_boyle", blockIds: ["b8", "b9", "b10"], rating: "again", extraShortenSteps: 1, calibrationFlag: true },
    ])
  })

  it("links unlabelled blocks to the single element of the unit, else reports them as unlinked", () => {
    const u: LufUnit = JSON.parse(JSON.stringify(elasticityUnit))
    const block = u.steps[1]!.blocks[0]!
    if (block.type !== "choice") throw new Error()
    delete block.knowledge_element_id
    expect(ratingsForUnit(u, [{ blockId: "b5", ...o(true, 1, 1, 1) }]).elements[0]?.knowledgeElementId).toBe("ke_01")
    u.knowledge_element_ids.push("ke_02")
    const r = ratingsForUnit(u, [{ blockId: "b5", ...o(true, 1, 1, 1) }])
    expect(r.elements).toEqual([])
    expect(r.unlinkedBlockIds).toEqual(["b5"])
  })

  it("skips blocks without a recorded result and explore-step blocks", () => {
    const u: LufUnit = JSON.parse(JSON.stringify(elasticityUnit))
    u.steps[0]!.blocks.push({ id: "bx", type: "numeric", prompt: "p", answer: 1, knowledge_element_id: "ke_01" })
    const r = ratingsForUnit(u, [{ blockId: "bx", ...o(false, 0, 1, 2) }])
    expect(r.elements).toEqual([])
  })
})

describe("patterns", () => {
  it("defines all 10 patterns", () => {
    expect(Object.keys(PATTERNS).sort()).toEqual([...PATTERN_IDS].sort())
    expect(PATTERN_IDS).toHaveLength(10)
  })

  it("maps knowledge types to patterns as in the 5.4 table", () => {
    expect(patternsForKnowledgeType("principle")).toEqual(["playground", "predict_reveal"])
    expect(patternsForKnowledgeType("concept")).toEqual(["predict_reveal", "sort_and_classify", "compare_contrast"])
    expect(patternsForKnowledgeType("procedure")).toEqual(["worked_example", "error_hunt"])
    expect(patternsForKnowledgeType("fact")).toEqual(["sort_and_classify"])
    expect(patternsForKnowledgeType("structure")).toEqual(["build_the_structure"])
    expect(patternsForKnowledgeType("case")).toEqual(["case_walkthrough"])
    expect(patternsForKnowledgeType("argument")).toEqual(["argument_builder", "compare_contrast"])
    expect(patternsForKnowledgeType("production")).toEqual(["error_hunt", "produce_and_review"])
    for (const t of KNOWLEDGE_TYPES) expect(patternsForKnowledgeType(t).length).toBeGreaterThan(0)
  })

  it("prefers the pattern seen least, or the requested one", () => {
    expect(choosePattern("concept")).toBe("predict_reveal")
    expect(choosePattern("concept", { predict_reveal: 2, sort_and_classify: 1 })).toBe("compare_contrast")
    expect(choosePattern("concept", { predict_reveal: 2, sort_and_classify: 1, compare_contrast: 3 })).toBe("sort_and_classify")
    expect(choosePattern("concept", {}, "error_hunt")).toBe("error_hunt")
  })

  it("matches step sequences", () => {
    expect(matchPatternSequence("playground", ["explore", "practice", "check"]).ok).toBe(true)
    expect(matchPatternSequence("playground", ["explore", "check"]).ok).toBe(true)
    expect(matchPatternSequence("playground", ["intro", "check"]).ok).toBe(false)
    expect(matchPatternSequence("worked_example", ["intro", "practice", "practice", "practice", "check"]).ok).toBe(true)
    expect(matchPatternSequence("sort_and_classify", ["intro", "practice", "practice", "check"]).ok).toBe(false)
    expect(matchPatternSequence("case_walkthrough", ["intro", "practice", "practice", "reflect", "check"]).ok).toBe(true)
    expect(matchPatternSequence("case_walkthrough", ["intro", "practice", "check"]).ok).toBe(false)
    expect(matchPatternSequence("argument_builder", ["intro", "practice", "reflect", "check"]).ok).toBe(true)
    expect(matchPatternSequence("produce_and_review", ["intro", "practice", "reflect", "check"]).ok).toBe(true)
    expect(matchPatternSequence("error_hunt", ["intro", "practice", "check", "check"]).ok).toBe(false)
    const bad = matchPatternSequence("error_hunt", ["intro", "check"])
    expect(bad.ok).toBe(false)
    if (!bad.ok) expect(bad.reason).toMatch(/practice/)
  })
})
