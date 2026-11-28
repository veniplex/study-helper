import { describe, expect, it } from "vitest"
import { blockSchema } from "./schema"
import {
  isAnswerComplete,
  longestCorrectSubsequence,
  matchesAccept,
  normalizeText,
  parseNumeric,
  scoreBlock,
} from "./scoring"
import type { ClosedBlock } from "./types"
import { recursionUnit } from "./examples/recursion"

/** Build a block through the schema so the tests also prove the shapes are valid. */
const mk = (b: unknown): ClosedBlock => blockSchema.parse(b) as ClosedBlock

const sumParts = (r: { score: number; parts: { score: number }[] }) => r.parts.reduce((s, p) => s + p.score, 0)

describe("normalisation (6.5)", () => {
  it("trims, collapses spaces and ignores case", () => {
    expect(normalizeText("  Hello \t  World ")).toBe("hello world")
    expect(normalizeText("  Hello  World ", true)).toBe("Hello World")
    expect(matchesAccept("  VENGAS ", ["vengas"])).toBe(true)
    expect(matchesAccept("Vengas", ["vengas"], true)).toBe(false)
    expect(matchesAccept("", [""])).toBe(false)
    expect(matchesAccept("a  b", ["A B"])).toBe(true)
  })

  it("compares composed and decomposed unicode as equal", () => {
    expect(matchesAccept("café", ["café"])).toBe(true)
  })

  it("parses numbers with decimal comma, thousands separators and units", () => {
    expect(parseNumeric("12.5")).toEqual({ value: 12.5 })
    expect(parseNumeric("12,5")).toEqual({ value: 12.5 })
    expect(parseNumeric("1.234,5")).toEqual({ value: 1234.5 })
    expect(parseNumeric("1,234.5")).toEqual({ value: 1234.5 })
    expect(parseNumeric("1 000")).toEqual({ value: 1000 })
    expect(parseNumeric("1.000.000")).toEqual({ value: 1_000_000 })
    expect(parseNumeric("−3")).toEqual({ value: -3 })
    expect(parseNumeric("-3e2")).toEqual({ value: -300 })
    expect(parseNumeric("12 kg")).toEqual({ value: 12, unit: "kg" })
    expect(parseNumeric("5 eV")).toEqual({ value: 5, unit: "eV" })
    expect(parseNumeric("5%")).toEqual({ value: 5, unit: "%" })
    expect(parseNumeric(7)).toEqual({ value: 7 })
    expect(parseNumeric("abc")).toBeNull()
    expect(parseNumeric("")).toBeNull()
    expect(parseNumeric(Number.NaN)).toBeNull()
  })
})

describe("choice", () => {
  const single = mk({
    id: "c", type: "choice", prompt: "p",
    options: [{ id: "a", text: "A" }, { id: "b", text: "B" }, { id: "c", text: "C" }],
    correct: ["b"],
  })
  const multi = mk({
    id: "m", type: "choice", prompt: "p", points: 4,
    options: [{ id: "a", text: "A" }, { id: "b", text: "B" }, { id: "c", text: "C" }, { id: "d", text: "D" }],
    correct: ["a", "c"], multiple: true,
  })

  it("scores single choice all or nothing", () => {
    expect(scoreBlock(single, ["b"])).toMatchObject({ score: 1, maxScore: 1, correct: true })
    expect(scoreBlock(single, ["a"])).toMatchObject({ score: 0, correct: false })
    expect(scoreBlock(single, ["a", "b"])).toMatchObject({ score: 0, correct: false })
    expect(scoreBlock(single, [])).toMatchObject({ score: 0, correct: false })
  })

  it("scores multiple choice: all correct and no wrong ones, partial credit otherwise", () => {
    expect(scoreBlock(multi, ["a", "c"])).toMatchObject({ score: 4, correct: true })
    expect(scoreBlock(multi, ["c", "a"])).toMatchObject({ score: 4, correct: true })
    expect(scoreBlock(multi, ["a"])).toMatchObject({ score: 2, correct: false })
    expect(scoreBlock(multi, ["a", "c", "d"])).toMatchObject({ score: 2, correct: false })
    expect(scoreBlock(multi, ["a", "b", "d"])).toMatchObject({ score: 0, correct: false })
    expect(scoreBlock(multi, ["b"])).toMatchObject({ score: 0, correct: false })
  })

  it("ignores unknown option ids and duplicates", () => {
    expect(scoreBlock(single, ["zzz", "b"])).toMatchObject({ score: 1, correct: true })
    expect(scoreBlock(single, ["b", "b"])).toMatchObject({ correct: true })
  })

  it("respects points", () => {
    const b = mk({ id: "c", type: "choice", prompt: "p", points: 3, options: [{ id: "a", text: "A" }, { id: "b", text: "B" }], correct: ["a"] })
    expect(scoreBlock(b, ["a"]).maxScore).toBe(3)
    expect(scoreBlock(b, ["a"]).score).toBe(3)
  })
})

describe("true_false", () => {
  const b = mk({
    id: "t", type: "true_false", points: 3,
    statements: [{ id: "s1", text: "x", correct: true }, { id: "s2", text: "y", correct: false }, { id: "s3", text: "z", correct: true }],
  })
  it("scores per statement", () => {
    const full = scoreBlock(b, { s1: true, s2: false, s3: true })
    expect(full).toMatchObject({ score: 3, correct: true })
    const part = scoreBlock(b, { s1: true, s2: true, s3: true })
    expect(part).toMatchObject({ score: 2, correct: false })
    expect(part.parts.map((p) => p.correct)).toEqual([true, false, true])
    expect(sumParts(part)).toBeCloseTo(part.score)
  })
  it("counts unanswered statements as wrong", () => {
    expect(scoreBlock(b, { s1: true })).toMatchObject({ score: 1 })
  })
})

describe("cloze", () => {
  const b = mk({
    id: "z", type: "cloze", template: "{{g1}} and {{g2}}",
    gaps: { g1: { accept: ["Paris", "paris, france"] }, g2: { accept: ["x"] } },
  })
  it("scores per gap with normalised compare", () => {
    expect(scoreBlock(b, { g1: "  PARIS ", g2: "X" })).toMatchObject({ score: 1, correct: true })
    expect(scoreBlock(b, { g1: "Paris,   France", g2: "y" })).toMatchObject({ score: 0.5, correct: false })
    expect(scoreBlock(b, { g1: "", g2: "" })).toMatchObject({ score: 0 })
    expect(scoreBlock(b, {})).toMatchObject({ score: 0 })
  })
  it("honours strict", () => {
    const s = mk({ id: "z", type: "cloze", strict: true, template: "{{g1}}", gaps: { g1: { accept: ["NaCl"] } } })
    expect(scoreBlock(s, { g1: "NaCl" }).correct).toBe(true)
    expect(scoreBlock(s, { g1: "nacl" }).correct).toBe(false)
  })
})

describe("numeric", () => {
  const plain = mk({ id: "n", type: "numeric", prompt: "p", answer: 12.5, tolerance: 0.1 })
  it("accepts values within tolerance, including decimal comma", () => {
    expect(scoreBlock(plain, "12.5").correct).toBe(true)
    expect(scoreBlock(plain, "12,55").correct).toBe(true)
    expect(scoreBlock(plain, 12.6).correct).toBe(true)
    expect(scoreBlock(plain, "12.7").correct).toBe(false)
    expect(scoreBlock(plain, "abc")).toMatchObject({ score: 0, correct: false })
    expect(scoreBlock(plain, "")).toMatchObject({ score: 0 })
  })
  it("is exact when no tolerance is given and survives float noise", () => {
    const b = mk({ id: "n", type: "numeric", prompt: "p", answer: 0.3 })
    expect(scoreBlock(b, 0.1 + 0.2).correct).toBe(true)
    expect(scoreBlock(b, "0.31").correct).toBe(false)
  })
  it("supports percent tolerance", () => {
    const b = mk({ id: "n", type: "numeric", prompt: "p", answer: 200, tolerance: 5, tolerance_type: "percent" })
    expect(scoreBlock(b, "209").correct).toBe(true)
    expect(scoreBlock(b, "211").correct).toBe(false)
  })
  it("checks units: omitted is fine, given must match unit or accept_units", () => {
    const b = mk({ id: "n", type: "numeric", prompt: "p", answer: 48, tolerance: 0.5, unit: "kPa", accept_units: ["kilopascal"] })
    expect(scoreBlock(b, "48").correct).toBe(true)
    expect(scoreBlock(b, "48 kPa").correct).toBe(true)
    expect(scoreBlock(b, "48 KPA").correct).toBe(true)
    expect(scoreBlock(b, "48 kilopascal").correct).toBe(true)
    expect(scoreBlock(b, "48 Pa").correct).toBe(false)
    expect(scoreBlock(plain, "12.5 kg").correct).toBe(false)
  })
  it("evaluates answer_expr with the current variables", () => {
    const b = mk({ id: "n", type: "numeric", prompt: "p", answer_expr: "price * 2", tolerance: 0 })
    expect(scoreBlock(b, "10", { vars: { price: 5 } }).correct).toBe(true)
    expect(scoreBlock(b, "10", { vars: { price: 6 } }).correct).toBe(false)
  })
  it("throws when the key itself cannot be evaluated", () => {
    const b = mk({ id: "n", type: "numeric", prompt: "p", answer_expr: "missing + 1" })
    expect(() => scoreBlock(b, "1")).toThrow()
    expect(() => scoreBlock(b, "abc")).toThrow()
  })
})

describe("order and timeline", () => {
  const b = mk({
    id: "o", type: "order", points: 4,
    items: [{ id: "a", text: "A" }, { id: "b", text: "B" }, { id: "c", text: "C" }, { id: "d", text: "D" }],
    correct_order: ["a", "b", "c", "d"],
  })
  it("gives full credit only for the exact order", () => {
    expect(scoreBlock(b, ["a", "b", "c", "d"])).toMatchObject({ score: 4, correct: true })
  })
  it("gives partial credit by longest correct subsequence", () => {
    const swap = scoreBlock(b, ["a", "c", "b", "d"])
    expect(swap).toMatchObject({ score: 3, correct: false })
    expect(sumParts(swap)).toBeCloseTo(3)
    expect(scoreBlock(b, ["d", "c", "b", "a"])).toMatchObject({ score: 1, correct: false })
    expect(scoreBlock(b, ["b", "c", "d", "a"])).toMatchObject({ score: 3, correct: false })
  })
  it("handles incomplete, duplicated and unknown ids", () => {
    expect(scoreBlock(b, ["a", "b"])).toMatchObject({ score: 2, correct: false })
    expect(scoreBlock(b, ["a", "a", "b", "c", "d"])).toMatchObject({ score: 4, correct: true })
    expect(scoreBlock(b, ["x", "a", "b", "c", "d"])).toMatchObject({ score: 4, correct: true })
    expect(scoreBlock(b, [])).toMatchObject({ score: 0, correct: false })
  })
  it("scores a timeline like an order block", () => {
    const t = mk({
      id: "t", type: "timeline",
      events: [{ id: "e1", text: "1" }, { id: "e2", text: "2" }, { id: "e3", text: "3" }],
      correct_order: ["e1", "e2", "e3"],
    })
    expect(scoreBlock(t, ["e1", "e2", "e3"]).correct).toBe(true)
    expect(scoreBlock(t, ["e2", "e1", "e3"])).toMatchObject({ correct: false })
    expect(scoreBlock(t, ["e2", "e1", "e3"]).score).toBeCloseTo(2 / 3)
  })
  it("computes the longest correct subsequence", () => {
    expect([...longestCorrectSubsequence(["a", "c", "b"], ["a", "b", "c"])].sort()).toHaveLength(2)
    expect(longestCorrectSubsequence([], ["a"]).size).toBe(0)
  })
})

describe("match, categorize, label, table_fill", () => {
  it("scores match per pair", () => {
    const b = mk({
      id: "m", type: "match", points: 2,
      left: [{ id: "l1", text: "a" }, { id: "l2", text: "b" }],
      right: [{ id: "r1", text: "x" }, { id: "r2", text: "y" }, { id: "r3", text: "z" }],
      pairs: [{ left: "l1", right: "r1" }, { left: "l2", right: "r2" }],
    })
    expect(scoreBlock(b, { l1: "r1", l2: "r2" })).toMatchObject({ score: 2, correct: true })
    expect(scoreBlock(b, { l1: "r1", l2: "r3" })).toMatchObject({ score: 1, correct: false })
    expect(scoreBlock(b, { l1: "r2", l2: "r1" })).toMatchObject({ score: 0 })
    expect(scoreBlock(b, { l1: "r1" })).toMatchObject({ score: 1 })
  })

  it("scores categorize per item", () => {
    const b = mk({
      id: "k", type: "categorize",
      buckets: [{ id: "x", text: "X" }, { id: "y", text: "Y" }],
      items: [{ id: "i1", text: "a", bucket: "x" }, { id: "i2", text: "b", bucket: "y" }, { id: "i3", text: "c", bucket: "y" }, { id: "i4", text: "d", bucket: "x" }],
    })
    expect(scoreBlock(b, { i1: "x", i2: "y", i3: "y", i4: "x" }).correct).toBe(true)
    expect(scoreBlock(b, { i1: "x", i2: "x", i3: "y", i4: "x" })).toMatchObject({ score: 0.75, correct: false })
  })

  it("scores label per region with normalised compare", () => {
    const b = mk({
      id: "lb", type: "label", figure_id: "fig",
      regions: [{ id: "r1", x: 10, y: 10, accept: ["aorta"] }, { id: "r2", x: 50, y: 50, accept: ["Vena cava", "vena cava superior"] }],
    })
    expect(scoreBlock(b, { r1: " Aorta", r2: "VENA  CAVA" }).correct).toBe(true)
    expect(scoreBlock(b, { r1: "aorta", r2: "heart" })).toMatchObject({ score: 0.5 })
  })

  it("scores table_fill per cell", () => {
    const b = mk({
      id: "tf", type: "table_fill", columns: ["A", "B"], rows: [["x", ""], ["y", ""]],
      blanks: [{ id: "c1", row: 0, col: 1, accept: ["1"] }, { id: "c2", row: 1, col: 1, accept: ["2", "two"] }],
    })
    expect(scoreBlock(b, { c1: "1", c2: "Two" }).correct).toBe(true)
    expect(scoreBlock(b, { c1: "1", c2: "3" })).toMatchObject({ score: 0.5 })
  })
})

describe("highlight", () => {
  const text = "Alpha beta gamma delta epsilon zeta"
  const b = mk({
    id: "h", type: "highlight", text, points: 2,
    targets: [{ start: 6, end: 10 }, { start: 22, end: 29 }],
    max_selections: 3,
  })
  it("gives full credit when every target is found and nothing else is marked", () => {
    expect(scoreBlock(b, [{ start: 6, end: 10 }, { start: 22, end: 29 }])).toMatchObject({ score: 2, correct: true })
    expect(scoreBlock(b, [{ start: 5, end: 11 }, { start: 22, end: 29 }])).toMatchObject({ score: 2, correct: true })
  })
  it("counts a target as found at 50 percent overlap", () => {
    expect(scoreBlock(b, [{ start: 6, end: 8 }]).score).toBe(1)
    expect(scoreBlock(b, [{ start: 6, end: 7 }]).score).toBe(0)
  })
  it("merges overlapping selections", () => {
    const r = scoreBlock(b, [{ start: 6, end: 8 }, { start: 8, end: 10 }])
    expect(r.score).toBe(1)
    expect(r.correct).toBe(false)
  })
  it("penalises stray selections and never goes below zero", () => {
    const stray = scoreBlock(b, [{ start: 6, end: 10 }, { start: 0, end: 5 }])
    expect(stray).toMatchObject({ score: 0, correct: false })
    expect(sumParts(stray)).toBeCloseTo(stray.score)
    const two = scoreBlock(b, [{ start: 6, end: 10 }, { start: 22, end: 29 }, { start: 0, end: 5 }])
    expect(two).toMatchObject({ score: 1, correct: false })
    expect(sumParts(two)).toBeCloseTo(1)
    expect(scoreBlock(b, [{ start: 0, end: 5 }, { start: 11, end: 15 }, { start: 30, end: 35 }]).score).toBe(0)
  })
  it("ignores invalid ranges and selections beyond max_selections", () => {
    expect(scoreBlock(b, [{ start: 10, end: 6 }, { start: -1, end: 4 }, { start: 1.5, end: 3 }]).score).toBe(0)
    const r = scoreBlock(b, [{ start: 0, end: 2 }, { start: 11, end: 12 }, { start: 13, end: 14 }, { start: 6, end: 10 }, { start: 22, end: 29 }])
    expect(r.score).toBe(0)
  })
  it("works on code too", () => {
    const c = mk({ id: "hc", type: "highlight", code: "a = 1\nb = a / 0", targets: [{ start: 6, end: 15 }] })
    expect(scoreBlock(c, [{ start: 6, end: 15 }]).correct).toBe(true)
  })
})

describe("stepper", () => {
  const unit = recursionUnit
  const stepper = unit.steps[1]!.blocks[0] as unknown as ClosedBlock
  it("scores per input step", () => {
    const full = scoreBlock(stepper, { i1: "1", i2: "2", i3: { g1: "2", g2: "6" } })
    expect(full).toMatchObject({ score: 1, maxScore: 1, correct: true })
    expect(full.parts.map((p) => p.id)).toEqual(["i1", "i2", "i3"])
    const part = scoreBlock(stepper, { i1: "1", i2: "3", i3: { g1: "2", g2: "6" } })
    expect(part.score).toBeCloseTo(2 / 3)
    expect(part.correct).toBe(false)
    const cloze = scoreBlock(stepper, { i1: "1", i2: "2", i3: { g1: "2", g2: "7" } })
    expect(cloze.score).toBeCloseTo(1 / 3 + 1 / 3 + 1 / 6)
    expect(scoreBlock(stepper, {})).toMatchObject({ score: 0 })
  })
})

describe("scoreBlock entry point", () => {
  it("scores malformed answers as zero instead of throwing", () => {
    const b = mk({ id: "c", type: "choice", prompt: "p", options: [{ id: "a", text: "A" }, { id: "b", text: "B" }], correct: ["a"] })
    for (const bad of [undefined, null, 5, "a", { a: 1 }, [1, 2]]) {
      expect(scoreBlock(b, bad)).toMatchObject({ score: 0, correct: false })
    }
  })

  it("keeps the part invariants for every result", () => {
    const b = mk({
      id: "m", type: "match", points: 3,
      left: [{ id: "l1", text: "a" }, { id: "l2", text: "b" }, { id: "l3", text: "c" }],
      right: [{ id: "r1", text: "x" }, { id: "r2", text: "y" }, { id: "r3", text: "z" }],
      pairs: [{ left: "l1", right: "r1" }, { left: "l2", right: "r2" }, { left: "l3", right: "r3" }],
    })
    const r = scoreBlock(b, { l1: "r1", l2: "r3", l3: "r2" })
    expect(r.maxScore).toBe(3)
    expect(r.parts.reduce((s, p) => s + p.maxScore, 0)).toBeCloseTo(3)
    expect(sumParts(r)).toBeCloseTo(r.score)
  })
})

describe("isAnswerComplete", () => {
  it("requires every part to be answered", () => {
    const cz = mk({ id: "z", type: "cloze", template: "{{g1}} {{g2}}", gaps: { g1: { accept: ["a"] }, g2: { accept: ["b"] } } })
    expect(isAnswerComplete(cz, { g1: "a" })).toBe(false)
    expect(isAnswerComplete(cz, { g1: "a", g2: " " })).toBe(false)
    expect(isAnswerComplete(cz, { g1: "a", g2: "x" })).toBe(true)
    const ch = mk({ id: "c", type: "choice", prompt: "p", options: [{ id: "a", text: "A" }, { id: "b", text: "B" }], correct: ["a"] })
    expect(isAnswerComplete(ch, [])).toBe(false)
    expect(isAnswerComplete(ch, ["a"])).toBe(true)
    const nu = mk({ id: "n", type: "numeric", prompt: "p", answer: 1 })
    expect(isAnswerComplete(nu, "abc")).toBe(false)
    expect(isAnswerComplete(nu, "1,5")).toBe(true)
    const od = mk({ id: "o", type: "order", items: [{ id: "a", text: "A" }, { id: "b", text: "B" }], correct_order: ["a", "b"] })
    expect(isAnswerComplete(od, ["a"])).toBe(false)
    expect(isAnswerComplete(od, ["b", "a"])).toBe(true)
    expect(isAnswerComplete(od, ["a", "a"])).toBe(false)
  })
})
