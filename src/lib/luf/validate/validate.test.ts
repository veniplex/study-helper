import { describe, expect, it } from "vitest"
import {
  codeReviewUnit, contractUnit, elasticityUnit, gasLawUnit, networkStackUnit, productRuleUnit, recursionUnit, subjunctiveUnit,
} from "../examples"
import type { LufUnit } from "../types"
import {
  CHECK_ORDER,
  checkAnswerKeys,
  checkExpressions,
  checkLanguageAndLength,
  checkPatternRules,
  checkReferences,
  sliderCombos,
  sliderSamples,
  validateUnit,
  validateUnitFull,
  type ValidationIssue,
} from "./index"

const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x))
type Mut = (u: LufUnit) => void
const mutated = (base: LufUnit, f: Mut): LufUnit => {
  const u = clone(base)
  f(u)
  return u
}
const codes = (issues: ValidationIssue[], check?: string) => issues.filter((i) => !check || i.check === check).map((i) => i.code)
const blk = (u: LufUnit, step: number, idx: number) => u.steps[step]!.blocks[idx]!

describe("validateUnit", () => {
  it("passes every golden example", () => {
    for (const u of [elasticityUnit, recursionUnit, subjunctiveUnit, contractUnit, networkStackUnit, gasLawUnit, productRuleUnit, codeReviewUnit]) {
      expect(validateUnit(clone(u)).issues).toEqual([])
    }
  })

  it("returns structured issues and never throws, even for garbage", () => {
    for (const bad of [null, undefined, 5, "x", [], {}, { luf_version: "1.0" }]) {
      const r = validateUnit(bad)
      expect(r.ok).toBe(false)
      expect(r.issues.length).toBeGreaterThan(0)
      for (const i of r.issues) expect(Object.keys(i).sort()).toEqual(["check", "code", "message", "path"])
    }
  })

  it("stops after the schema check when the schema fails", () => {
    const u = mutated(elasticityUnit, (x) => {
      ;(x as unknown as Record<string, unknown>).extra = 1
      x.steps[1]!.blocks[0]!.id = "b1"
    })
    expect([...new Set(codes(validateUnit(u).issues, undefined))]).toEqual(["unknown_property"])
  })

  it("orders issues by check, following table 7.2", () => {
    expect(CHECK_ORDER).toEqual(["schema", "references", "expressions", "answer_keys", "solvability", "grounding", "language_length", "pattern_rules"])
    const u = mutated(elasticityUnit, (x) => {
      x.pattern = "error_hunt" // pattern_rules
      const c = blk(x, 1, 0)
      if (c.type === "choice") c.correct = ["zzz"] // answer_keys
      const m = blk(x, 0, 2)
      if (m.type === "meter") m.max = 50 // expressions
      x.steps[0]!.blocks[0]!.id = "b5" // references (duplicate)
    })
    const order = validateUnit(u).issues.map((i) => i.check)
    const ranks = order.map((c) => CHECK_ORDER.indexOf(c))
    expect(ranks).toEqual([...ranks].sort((a, b) => a - b))
    expect(new Set(order)).toEqual(new Set(["references", "expressions", "answer_keys", "pattern_rules"]))
  })
})

describe("check: schema", () => {
  it("reports missing required fields with a path", () => {
    const u = mutated(elasticityUnit, (x) => { delete (x as Partial<LufUnit>).title })
    expect(validateUnit(u).issues).toEqual([expect.objectContaining({ check: "schema", path: "title", code: "invalid_type" })])
  })
  it("reports limits exceeded", () => {
    const u = mutated(elasticityUnit, (x) => { x.steps[0]!.blocks = Array.from({ length: 6 }, (_, i) => ({ id: `t${i}`, type: "text" as const, md: "x" })) })
    expect(codes(validateUnit(u).issues)).toContain("limit_exceeded")
  })
  it("explains a failing stepper step union by its closest branch", () => {
    const u = mutated(recursionUnit, (x) => {
      const s = blk(x, 1, 0)
      if (s.type === "stepper") (s.steps[1] as unknown as { input: { answer: unknown } }).input.answer = "one"
    })
    const r = validateUnit(u)
    expect(r.issues[0]).toMatchObject({ check: "schema", path: expect.stringContaining("steps[1].blocks[0].steps[1].input.answer") })
  })
})

describe("check: references", () => {
  const refs = (u: LufUnit, o = {}) => checkReferences(u, o)

  it("finds duplicate ids (steps, blocks, nested blocks, options)", () => {
    expect(codes(refs(mutated(elasticityUnit, (u) => { u.steps[1]!.id = "s1" })))).toEqual(["duplicate_id"])
    expect(codes(refs(mutated(elasticityUnit, (u) => { blk(u, 1, 0).id = "b1" })))).toEqual(["duplicate_id"])
    expect(codes(refs(mutated(recursionUnit, (u) => { const r = blk(u, 1, 2); if (r.type === "reveal") r.blocks[0]!.id = "b5" })))).toEqual(["duplicate_id"])
    expect(codes(refs(mutated(recursionUnit, (u) => { const s = blk(u, 1, 0); if (s.type === "stepper") (s.steps[2] as unknown as { input: { id: string } }).input.id = "i1" })))).toEqual(["duplicate_id"])
    const opt = refs(mutated(elasticityUnit, (u) => { const c = blk(u, 1, 0); if (c.type === "choice") c.options[1]!.id = "a" }))
    expect(opt[0]).toMatchObject({ code: "duplicate_id", path: "steps[1].blocks[0].options[1].id" })
  })

  it("finds duplicate and reserved variable names", () => {
    expect(codes(refs(mutated(elasticityUnit, (u) => { u.variables!.push({ name: "price", type: "number", initial: 1 }) })))).toContain("duplicate_variable")
    expect(codes(refs(mutated(elasticityUnit, (u) => { u.variables!.push({ name: "min", type: "number", initial: 1 }) })))).toContain("reserved_variable_name")
    expect(codes(refs(mutated(elasticityUnit, (u) => { u.variables!.push({ name: "and", type: "number", initial: 1 }) })))).toContain("reserved_variable_name")
  })

  it("finds bind and expr naming a missing variable", () => {
    const bind = refs(mutated(elasticityUnit, (u) => { const s = blk(u, 0, 1); if (s.type === "slider") s.bind = "cost" }))
    expect(bind[0]).toMatchObject({ code: "unknown_variable", path: "steps[0].blocks[1].bind" })
    const meter = refs(mutated(elasticityUnit, (u) => { const m = blk(u, 0, 2); if (m.type === "meter") m.expr = "qty + tax" }))
    expect(meter[0]).toMatchObject({ code: "unknown_variable", path: "steps[0].blocks[2].expr" })
    const variable = refs(mutated(elasticityUnit, (u) => { u.variables![1]!.expr = "110 - 10 * cost" }))
    expect(variable[0]).toMatchObject({ code: "unknown_variable", path: "variables[1].expr" })
    const plot = refs(mutated(gasLawUnit, (u) => { const p = blk(u, 0, 3); if (p.type === "plot") p.x.var = "W" }))
    expect(plot[0]).toMatchObject({ code: "unknown_variable", path: "steps[0].blocks[3].x.var" })
  })

  it("finds variable cycles", () => {
    const r = refs(mutated(elasticityUnit, (u) => { u.variables![0] = { name: "price", type: "number", expr: "revenue / 80" } }))
    expect(codes(r)).toContain("variable_cycle")
  })

  it("rejects binding or plotting computed variables and double binds", () => {
    expect(codes(refs(mutated(elasticityUnit, (u) => { const s = blk(u, 0, 1); if (s.type === "slider") s.bind = "qty" })))).toContain("bind_computed_variable")
    expect(codes(refs(mutated(gasLawUnit, (u) => { const p = blk(u, 0, 3); if (p.type === "plot") p.x.var = "pressure" })))).toContain("plot_variable_computed")
    expect(codes(refs(mutated(elasticityUnit, (u) => { u.steps[0]!.blocks.push({ id: "b9", type: "slider", label: "x", bind: "price", min: 1, max: 2, step: 1 }) })))).toContain("duplicate_bind")
  })

  it("finds show_if naming a missing block, or a block that takes no answer", () => {
    const missing = refs(mutated(elasticityUnit, (u) => { blk(u, 1, 0).show_if = 'answer("nope") == "a"' }))
    expect(missing[0]).toMatchObject({ code: "unknown_block", path: "steps[1].blocks[0].show_if" })
    const display = refs(mutated(elasticityUnit, (u) => { blk(u, 1, 0).show_if = 'correct("b1")' }))
    expect(display[0]).toMatchObject({ code: "block_ref_not_input" })
    const noVar = refs(mutated(elasticityUnit, (u) => { blk(u, 1, 0).show_if = "ghost > 1" }))
    expect(noVar[0]).toMatchObject({ code: "unknown_variable" })
    expect(refs(mutated(elasticityUnit, (u) => { blk(u, 1, 0).show_if = 'answer("b2") > 3 and attempts("b5") >= 0' }))).toEqual([])
  })

  it("skips expressions that do not parse (the expressions check reports them)", () => {
    expect(refs(mutated(elasticityUnit, (u) => { blk(u, 1, 0).show_if = "answer(" }))).toEqual([])
  })

  it("checks figure and chunk ids only against the sets passed in", () => {
    const u = networkStackUnit
    expect(refs(u)).toEqual([])
    const figs = refs(u, { knownFigureIds: new Set(["other"]) })
    expect(codes(figs)).toEqual(["unknown_figure", "unknown_figure"])
    expect(figs.map((f) => f.path)).toEqual(["steps[0].blocks[1].figure_id", "steps[1].blocks[0].figure_id"])
    expect(refs(u, { knownFigureIds: new Set(["fig_stack"]) })).toEqual([])
    expect(codes(refs(u, { knownChunkIds: new Set(["x"]) }))).toEqual(["unknown_chunk"])
    expect(refs(u, { knownChunkIds: new Set(["ch_net_5"]) })).toEqual([])
    const blockSrc = mutated(elasticityUnit, (x) => { blk(x, 0, 0).sources = [{ chunk_id: "zzz", material_id: "m_01" }] })
    expect(refs(blockSrc, { knownChunkIds: new Set(["ch_118"]) })[0]).toMatchObject({ code: "unknown_chunk", path: "steps[0].blocks[0].sources[0].chunk_id" })
    const rubric = mutated(contractUnit, (x) => { const l = blk(x, 3, 0); if (l.type === "long_answer") l.rubric[0]!.sources = [{ chunk_id: "zzz", material_id: "m" }] })
    expect(codes(refs(rubric, { knownChunkIds: new Set(["ch_law_31"]) }))).toEqual(["unknown_chunk"])
  })

  it("finds unknown knowledge element ids", () => {
    const r = refs(mutated(elasticityUnit, (u) => { const c = blk(u, 1, 0); if (c.type === "choice") c.knowledge_element_id = "ke_99" }))
    expect(r[0]).toMatchObject({ code: "unknown_knowledge_element", path: "steps[1].blocks[0].knowledge_element_id" })
  })
})

describe("check: expressions", () => {
  const ex = (u: LufUnit, o = {}) => checkExpressions(u, o)

  it("reports parse errors with the path", () => {
    const r = ex(mutated(elasticityUnit, (u) => { u.variables![2]!.expr = "price *" }))
    expect(r[0]).toMatchObject({ check: "expressions", code: "parse_error", path: "variables[2].expr" })
    expect(ex(mutated(elasticityUnit, (u) => { blk(u, 1, 0).show_if = "answer(" }))[0]).toMatchObject({ code: "parse_error", path: "steps[1].blocks[0].show_if" })
  })

  it("reports unknown functions and wrong arity", () => {
    expect(codes(ex(mutated(elasticityUnit, (u) => { u.variables![1]!.expr = "foo(price)" })))).toContain("unknown_function")
    expect(codes(ex(mutated(elasticityUnit, (u) => { u.variables![1]!.expr = "sqrt(price, 2)" })))).toContain("wrong_arity")
  })

  it("finds division by zero anywhere in the slider range", () => {
    // price runs 1..10 and hits 5
    const r = ex(mutated(elasticityUnit, (u) => { u.variables![1]!.expr = "100 / (price - 5)" }))
    expect(r[0]).toMatchObject({ code: "division_by_zero", path: "variables[1].expr" })
    expect(r[0]!.message).toMatch(/price = 5/)
    // the initial value 3 alone would not have found it
    const lone = mutated(elasticityUnit, (u) => { u.variables![1]!.expr = "100 / (price - 5)" })
    expect(codes(ex(lone))).toContain("division_by_zero")
  })

  it("finds non-finite values", () => {
    const r = ex(mutated(elasticityUnit, (u) => { u.variables![1]!.expr = "sqrt(price - 4)" }))
    expect(codes(r)).toContain("non_finite")
    expect(codes(ex(mutated(elasticityUnit, (u) => { u.variables![1]!.expr = "10 ^ (price * 100)" })))).toContain("non_finite")
  })

  it("finds a meter value above its max", () => {
    const r = ex(mutated(elasticityUnit, (u) => { const m = blk(u, 0, 3); if (m.type === "meter") m.max = 250 }))
    expect(r[0]).toMatchObject({ code: "meter_over_max", path: "steps[0].blocks[3].expr" })
    expect(ex(mutated(elasticityUnit, (u) => { const m = blk(u, 0, 3); if (m.type === "meter") m.max = 300 }))).toEqual([])
  })

  it("evaluates plot series over their x range", () => {
    const r = ex(mutated(gasLawUnit, (u) => { const p = blk(u, 0, 3); if (p.type === "plot") p.x.min = 0 }))
    expect(r[0]).toMatchObject({ code: "division_by_zero", path: "steps[0].blocks[3].series[0].expr" })
    const bad = ex(mutated(gasLawUnit, (u) => { const p = blk(u, 0, 3); if (p.type === "plot") p.series[0]!.expr = "k / V > 1" }))
    expect(codes(bad)).toContain("type_error")
  })

  it("requires conditions to be boolean", () => {
    expect(codes(ex(mutated(gasLawUnit, (u) => { const s = blk(u, 0, 4); if (s.type === "state_text") s.cases[0]!.when = "pressure + 1" })))).toContain("expr_not_boolean")
    expect(codes(ex(mutated(elasticityUnit, (u) => { blk(u, 1, 0).show_if = "price + 1" })))).toContain("expr_not_boolean")
  })

  it("requires meters to be numbers", () => {
    expect(codes(ex(mutated(elasticityUnit, (u) => { const m = blk(u, 0, 2); if (m.type === "meter") m.expr = "price > 1" })))).toContain("expr_not_number")
  })

  it("checks slider and plot ranges and the bound initial value", () => {
    expect(codes(ex(mutated(elasticityUnit, (u) => { const s = blk(u, 0, 1); if (s.type === "slider") { s.min = 10; s.max = 1 } })))).toContain("slider_range_invalid")
    expect(codes(ex(mutated(elasticityUnit, (u) => { u.variables![0]!.initial = 50 })))).toContain("bind_initial_out_of_range")
    expect(codes(ex(mutated(elasticityUnit, (u) => { u.variables![0] = { name: "price", type: "string", initial: "x" } })))).toContain("bind_not_number")
    expect(codes(ex(mutated(gasLawUnit, (u) => { const p = blk(u, 0, 3); if (p.type === "plot") { p.x.min = 5; p.x.max = 5 } })))).toContain("plot_range_invalid")
  })

  it("checks the declared variable type", () => {
    expect(codes(ex(mutated(elasticityUnit, (u) => { u.variables![2]!.type = "boolean" })))).toContain("variable_type_mismatch")
  })

  it("accepts conditions that read block state", () => {
    expect(ex(mutated(elasticityUnit, (u) => { blk(u, 1, 0).show_if = 'attempts("b5") >= 1 or answer("b5") == "a"' }))).toEqual([])
  })

  it("does not repeat the same problem for every slider sample", () => {
    const r = ex(mutated(elasticityUnit, (u) => { u.variables![1]!.expr = "1 / 0" }))
    expect(r.filter((i) => i.path === "variables[1].expr")).toHaveLength(1)
  })
})

describe("slider sampling", () => {
  it("samples min, max and every step, thinned to the cap", () => {
    expect(sliderSamples({ min: 1, max: 5, step: 1 })).toEqual([1, 2, 3, 4, 5])
    expect(sliderSamples({ min: 0, max: 1, step: 0.25 })).toEqual([0, 0.25, 0.5, 0.75, 1])
    expect(sliderSamples({ min: 0, max: 10, step: 3 })).toEqual([0, 3, 6, 9, 10])
    const many = sliderSamples({ min: 0, max: 1000, step: 1 }, 25)
    expect(many.length).toBeLessThanOrEqual(25)
    expect(many[0]).toBe(0)
    expect(many[many.length - 1]).toBe(1000)
    expect(sliderSamples({ min: 3, max: 3, step: 1 })).toEqual([3])
  })

  it("uses the full product for few sliders and sweeps plus corners for many", () => {
    expect(sliderCombos(recursionUnit)).toEqual([{}])
    expect(sliderCombos(elasticityUnit)).toHaveLength(10)
    const u = clone(elasticityUnit)
    for (let i = 0; i < 4; i++) {
      u.variables!.push({ name: `v${i}`, type: "number", initial: 1 })
      u.steps[0]!.blocks.push({ id: `sl${i}`, type: "slider", label: "x", bind: `v${i}`, min: 0, max: 100, step: 1 })
    }
    const combos = sliderCombos(u, 25)
    expect(combos.length).toBeLessThan(500)
    expect(combos.length).toBeGreaterThan(20)
    expect(combos.some((c) => c.v0 === 0 && c.v1 === 100)).toBe(true)
  })
})

describe("check: answer keys", () => {
  const ak = (u: LufUnit) => checkAnswerKeys(u)

  it("finds correct ids that are not options", () => {
    const r = ak(mutated(elasticityUnit, (u) => { const c = blk(u, 1, 0); if (c.type === "choice") c.correct = ["z"] }))
    expect(r[0]).toMatchObject({ check: "answer_keys", code: "correct_not_in_options", path: "steps[1].blocks[0].correct[0]" })
    expect(codes(ak(mutated(elasticityUnit, (u) => { const c = blk(u, 1, 0); if (c.type === "choice") c.correct = ["a", "b", "c"] })))).toContain("all_options_correct")
    expect(codes(ak(mutated(elasticityUnit, (u) => { const c = blk(u, 1, 0); if (c.type === "choice") { c.correct = ["a", "b"]; c.multiple = false } })))).toContain("single_choice_many_correct")
    expect(codes(ak(mutated(elasticityUnit, (u) => { const c = blk(u, 1, 0); if (c.type === "choice") c.correct = ["a", "a"] })))).toContain("correct_duplicate")
  })

  it("finds empty accept lists and accepted answers missing from the options", () => {
    expect(codes(ak(mutated(recursionUnit, (u) => { const c = blk(u, 2, 1); if (c.type === "cloze") c.gaps.g1!.accept = [" "] })))).toContain("empty_accept")
    expect(codes(ak(mutated(subjunctiveUnit, (u) => { const c = blk(u, 1, 2); if (c.type === "cloze") c.gaps.g1!.accept = ["tengas"] })))).toContain("answer_not_in_options")
    expect(codes(ak(mutated(networkStackUnit, (u) => { const t = blk(u, 2, 0); if (t.type === "table_fill") t.blanks[0]!.accept = [""] })))).toContain("empty_accept")
    expect(codes(ak(mutated(networkStackUnit, (u) => { const l = blk(u, 1, 0); if (l.type === "label") l.regions[0]!.accept = ["nothing"] })))).toContain("answer_not_in_options")
  })

  it("finds order and timeline lists that are not permutations", () => {
    expect(codes(ak(mutated(recursionUnit, (u) => { const o = blk(u, 1, 1); if (o.type === "order") o.correct_order = ["f1", "f2"] })))).toContain("order_not_permutation")
    expect(codes(ak(mutated(recursionUnit, (u) => { const o = blk(u, 1, 1); if (o.type === "order") o.correct_order = ["f1", "f1", "f2"] })))).toContain("order_not_permutation")
    expect(codes(ak(mutated(recursionUnit, (u) => { const o = blk(u, 1, 1); if (o.type === "order") o.correct_order = ["f1", "f2", "zz"] })))).toContain("order_not_permutation")
    expect(codes(ak(mutated(networkStackUnit, (u) => { const t = blk(u, 2, 1); if (t.type === "timeline") t.correct_order = ["e1", "e2", "e3"] })))).toContain("order_not_permutation")
    expect(codes(ak(mutated(networkStackUnit, (u) => { const t = blk(u, 2, 1); if (t.type === "timeline") t.dates = { zz: "1" } })))).toContain("date_unknown_event")
  })

  it("finds numeric.answer_expr that cannot be evaluated", () => {
    expect(codes(ak(mutated(gasLawUnit, (u) => { const n = blk(u, 2, 0); if (n.type === "numeric") n.answer_expr = "k /" })))).toContain("answer_expr_not_evaluable")
    expect(codes(ak(mutated(gasLawUnit, (u) => { const n = blk(u, 2, 0); if (n.type === "numeric") n.answer_expr = "ghost * 2" })))).toContain("answer_expr_not_evaluable")
    expect(ak(mutated(gasLawUnit, (u) => { const n = blk(u, 2, 0); if (n.type === "numeric") n.answer_expr = "k / (V - 10)" }))[0]).toMatchObject({ code: "answer_expr_not_evaluable", path: "steps[2].blocks[0].answer_expr" })
    expect(codes(ak(mutated(gasLawUnit, (u) => { const n = blk(u, 2, 0); if (n.type === "numeric") n.answer_expr = "k > 1" })))).toContain("answer_expr_not_evaluable")
    expect(ak(gasLawUnit)).toEqual([])
  })

  it("finds inconsistent cloze, match, categorize, table_fill and highlight keys", () => {
    expect(codes(ak(mutated(recursionUnit, (u) => { const c = blk(u, 2, 1); if (c.type === "cloze") c.template = "no gap here" })))).toEqual(expect.arrayContaining(["cloze_no_gaps", "cloze_gap_unused"]))
    expect(codes(ak(mutated(recursionUnit, (u) => { const c = blk(u, 2, 1); if (c.type === "cloze") c.template = "{{g1}} {{g2}}" })))).toContain("cloze_gap_undefined")
    expect(codes(ak(mutated(subjunctiveUnit, (u) => { const m = blk(u, 1, 1); if (m.type === "match") m.pairs.pop() })))).toContain("pairs_incomplete")
    expect(codes(ak(mutated(subjunctiveUnit, (u) => { const m = blk(u, 1, 1); if (m.type === "match") m.pairs[1]!.right = "r1" })))).toContain("pairs_right_reused")
    expect(codes(ak(mutated(subjunctiveUnit, (u) => { const m = blk(u, 1, 1); if (m.type === "match") m.pairs[0]!.right = "r9" })))).toContain("pair_unknown_item")
    expect(codes(ak(mutated(subjunctiveUnit, (u) => { const c = blk(u, 1, 0); if (c.type === "categorize") c.items[0]!.bucket = "maybe" })))).toContain("bucket_unknown")
    expect(codes(ak(mutated(subjunctiveUnit, (u) => { const c = blk(u, 1, 0); if (c.type === "categorize") c.items.forEach((i) => (i.bucket = "subj")) })))).toContain("bucket_empty")
    expect(codes(ak(mutated(networkStackUnit, (u) => { const t = blk(u, 2, 0); if (t.type === "table_fill") t.blanks[0]!.row = 4 })))).toContain("blank_out_of_range")
    expect(codes(ak(mutated(networkStackUnit, (u) => { const t = blk(u, 2, 0); if (t.type === "table_fill") t.blanks[0]!.col = 0 })))).toContain("blank_cell_not_empty")
    expect(codes(ak(mutated(networkStackUnit, (u) => { const t = blk(u, 2, 0); if (t.type === "table_fill") { t.blanks[1]!.row = 0; t.blanks[1]!.col = 1 } })))).toContain("blank_duplicate_cell")
    expect(codes(ak(mutated(productRuleUnit, (u) => { const h = blk(u, 1, 0); if (h.type === "highlight") h.targets[0]!.end = 9999 })))).toContain("target_out_of_range")
    expect(codes(ak(mutated(productRuleUnit, (u) => { const h = blk(u, 1, 0); if (h.type === "highlight") h.targets.push({ start: h.targets[0]!.start + 1, end: h.targets[0]!.end - 1 }) })))).toContain("targets_overlap")
    expect(codes(ak(mutated(productRuleUnit, (u) => { const h = blk(u, 1, 0); if (h.type === "highlight") h.max_selections = 0 as never })))).toContain("max_selections_too_low")
  })

  it("checks inputs embedded in a stepper", () => {
    const r = ak(mutated(recursionUnit, (u) => {
      const s = blk(u, 1, 0)
      if (s.type === "stepper") (s.steps[3] as unknown as { input: { gaps: { g1: { accept: string[] } } } }).input.gaps.g1.accept = [""]
    }))
    expect(r[0]).toMatchObject({ code: "empty_accept", path: "steps[1].blocks[0].steps[3].input.gaps.g1.accept".replace(".accept", "") + ".accept" })
    expect(codes(ak(mutated(recursionUnit, (u) => { const s = blk(u, 1, 0); if (s.type === "stepper") s.steps = [{ shown: "a" }, { shown: "b" }] })))).toContain("stepper_no_input")
  })

  it("finds blocks with a rubric that awards nothing is impossible by schema, but zero-point sums are caught", () => {
    expect(codes(ak(mutated(contractUnit, (u) => { const l = blk(u, 3, 0); if (l.type === "long_answer") l.rubric.forEach((r) => (r.points = 0)) })))).toContain("rubric_no_points")
  })
})

describe("check: language and length", () => {
  it("flags the wrong language", () => {
    const r = checkLanguageAndLength(mutated(elasticityUnit, (u) => { u.language = "de" }))
    expect(codes(r)).toEqual(["language_mismatch"])
    expect(checkLanguageAndLength(mutated(contractUnit, (u) => { u.language = "en" })).map((i) => i.code)).toEqual(["language_mismatch"])
    expect(checkLanguageAndLength(mutated(contractUnit, (u) => { u.language = "fr" })).map((i) => i.code)).toEqual(["language_mismatch"])
  })
  it("accepts regional tags and unknown languages", () => {
    expect(checkLanguageAndLength(mutated(elasticityUnit, (u) => { u.language = "en-GB" }))).toEqual([])
    expect(checkLanguageAndLength(mutated(elasticityUnit, (u) => { u.language = "sv" }))).toEqual([])
  })
  it("flags a unit whose language differs from the course language", () => {
    expect(codes(checkLanguageAndLength(elasticityUnit, { expectedLanguage: "de" }))).toEqual(["language_not_expected"])
    expect(checkLanguageAndLength(elasticityUnit, { expectedLanguage: "en-US" })).toEqual([])
  })
  it("flags text over the word limit, too many blocks and a wrong step count (also on documents the schema never saw)", () => {
    const long = mutated(elasticityUnit, (u) => { const t = blk(u, 0, 0); if (t.type === "text") t.md = Array.from({ length: 61 }, () => "w").join(" ") })
    expect(checkLanguageAndLength(long)[0]).toMatchObject({ code: "text_too_long", path: "steps[0].blocks[0].md" })
    const many = mutated(elasticityUnit, (u) => { u.steps[0]!.blocks.push(...Array.from({ length: 3 }, (_, i) => ({ id: `x${i}`, type: "text" as const, md: "hi" }))) })
    expect(codes(checkLanguageAndLength(many))).toContain("too_many_blocks")
    expect(codes(checkLanguageAndLength(mutated(elasticityUnit, (u) => { u.steps = [u.steps[0]!] })))).toContain("step_count")
    const state = mutated(gasLawUnit, (u) => { const s = blk(u, 0, 4); if (s.type === "state_text") s.cases[0]!.md = Array.from({ length: 70 }, () => "w").join(" ") })
    expect(checkLanguageAndLength(state)[0]).toMatchObject({ code: "text_too_long", path: "steps[0].blocks[4].cases[0].md" })
  })
})

describe("check: pattern rules", () => {
  const pr = checkPatternRules
  it("requires a final check step", () => {
    expect(codes(pr(mutated(elasticityUnit, (u) => { u.steps[1]!.kind = "practice" })))).toContain("no_check_step")
    expect(codes(pr(mutated(elasticityUnit, (u) => { u.steps.push({ id: "s3", kind: "reflect", title: "t", blocks: [{ id: "t9", type: "text", md: "hi" }] }) })))).toContain("final_step_not_check")
  })
  it("requires at least one scored block in the check step", () => {
    const r = pr(mutated(elasticityUnit, (u) => { const c = blk(u, 1, 0); if (c.type === "choice") c.scored = false }))
    expect(r[0]).toMatchObject({ code: "no_scored_block", path: "steps[1].blocks" })
    expect(codes(pr(mutated(elasticityUnit, (u) => { u.steps[1]!.blocks = [{ id: "t9", type: "text", md: "hi" }] })))).toContain("no_scored_block")
    // an unscored-by-default self_explain does not count
    expect(codes(pr(mutated(codeReviewUnit, (u) => { u.steps[3]!.blocks = [{ id: "se", type: "self_explain", prompt: "p", rubric: [{ id: "r1", text: "t", points: 1 }] }] })))).toContain("no_scored_block")
  })
  it("requires a step sequence allowed for the pattern", () => {
    const r = pr(mutated(elasticityUnit, (u) => { u.pattern = "error_hunt" }))
    expect(codes(r)).toContain("pattern_sequence")
    expect(pr(mutated(recursionUnit, (u) => { u.pattern = "sort_and_classify" })).some((i) => i.code === "pattern_sequence")).toBe(false)
    expect(codes(pr(mutated(contractUnit, (u) => { u.steps.splice(3, 1) })))).toContain("pattern_sequence")
    expect(codes(pr(mutated(subjunctiveUnit, (u) => { u.steps.splice(1, 0, clone(u.steps[1]!)); u.steps[1]!.id = "sx" })))).toContain("pattern_sequence")
  })
  it("requires at least one core block of the pattern", () => {
    const r = pr(mutated(elasticityUnit, (u) => { u.pattern = "playground"; u.steps[0]!.blocks = [{ id: "t1", type: "text", md: "x" }]; blk(u, 1, 0).type = "true_false" as never }))
    expect(codes(r)).toContain("pattern_core_block_missing")
    expect(pr(elasticityUnit)).toEqual([])
  })
})

describe("model-based checks plug in", () => {
  const fake = (check: "solvability" | "grounding", code: string) => (u: LufUnit): ValidationIssue[] => [
    { check, path: "steps[1].blocks[0]", code, message: `${u.id} says ${code}` },
  ]

  it("runs after the code checks pass and keeps table order", async () => {
    const withPattern = mutated(elasticityUnit, (u) => { u.language = "de" }) // language_length issue, not blocking
    const r = await validateUnitFull(withPattern, {}, { solvability: fake("solvability", "blind_solve_mismatch"), grounding: fake("grounding", "statement_unsupported") })
    expect(r.issues.map((i) => i.check)).toEqual(["solvability", "grounding", "language_length"])
    expect(r.ok).toBe(false)
  })

  it("is ok when everything passes", async () => {
    const r = await validateUnitFull(elasticityUnit, {}, { solvability: () => [], grounding: async () => [] })
    expect(r).toMatchObject({ ok: true, issues: [] })
    expect(r.unit?.id).toBe("u_01")
  })

  it("skips the model checks when schema, references, expressions or answer keys already failed", async () => {
    let called = 0
    const spy = () => { called++; return [] }
    const broken = mutated(elasticityUnit, (u) => { const c = blk(u, 1, 0); if (c.type === "choice") c.correct = ["z"] })
    const r = await validateUnitFull(broken, {}, { solvability: spy, grounding: spy })
    expect(called).toBe(0)
    expect(codes(r.issues)).toEqual(["correct_not_in_options"])
    await validateUnitFull({ nonsense: true }, {}, { solvability: spy })
    expect(called).toBe(0)
  })

  it("works without any model check", async () => {
    expect((await validateUnitFull(elasticityUnit)).ok).toBe(true)
  })
})
