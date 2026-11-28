import { describe, expect, it } from "vitest"
import { contractUnit } from "./examples/contract"
import { elasticityUnit } from "./examples/elasticity"
import { recursionUnit } from "./examples/recursion"
import { productRuleUnit } from "./examples/product-rule"
import {
  blockReader,
  createSession,
  feedbackText,
  hintsShown,
  pendingOpenBlocks,
  primaryButton,
  reduceSession,
  sessionReducer,
  visibleBlocks,
  type SessionAction,
  type SessionState,
} from "./session"
import type { LufUnit } from "./types"

function run(state: SessionState, ...actions: SessionAction[]): SessionState {
  return actions.reduce((s, a) => sessionReducer(s, a), state)
}
const ids = (s: SessionState) => visibleBlocks(s).map((b) => b.id)

describe("session: the 5.1 example from JSON alone", () => {
  const unit = JSON.parse(JSON.stringify(elasticityUnit)) as LufUnit

  it("is idle until started, and start emits unit_started", () => {
    const s0 = createSession(unit)
    expect(s0.status).toBe("idle")
    expect(primaryButton(s0).disabled).toBe(true)
    expect(sessionReducer(s0, { type: "next", now: 1 })).toBe(s0)
    const r = reduceSession(s0, { type: "start", now: 1000 })
    expect(r.events).toEqual([{ type: "unit_started", unitId: "u_01", at: 1000 }])
    expect(r.state.status).toBe("running")
  })

  it("runs from start to finish with the right buttons, variables and events", () => {
    let s = run(createSession(unit), { type: "start", now: 1000 })
    // step 1 (explore): no scored block, so "Next"
    expect(s.stepIndex).toBe(0)
    expect(primaryButton(s)).toEqual({ label: "Next", disabled: false })
    expect(s.vars).toMatchObject({ price: 3, qty: 80, revenue: 240 })

    // the slider drives the variables
    s = run(s, { type: "answer", blockId: "b2", answer: 5, now: 1100 })
    expect(s.vars).toMatchObject({ price: 5, qty: 60, revenue: 300 })
    s = run(s, { type: "answer", blockId: "b2", answer: 5.4, now: 1110 }) // snaps to the step
    expect(s.vars.price).toBe(5)
    s = run(s, { type: "answer", blockId: "b2", answer: 99, now: 1120 }) // clamps to max
    expect(s.vars.price).toBe(10)
    s = run(s, { type: "answer", blockId: "b2", answer: "abc", now: 1130 }) // ignored
    expect(s.vars.price).toBe(10)
    expect(blockReader(s).answer("b2")).toBe(10)

    s = run(s, { type: "next", now: 2000 })
    expect(s.stepIndex).toBe(1)
    // step 2 (check): scored block without an answer -> "Check", disabled
    expect(primaryButton(s)).toEqual({ label: "Check", disabled: true })
    expect(sessionReducer(s, { type: "next", now: 2001 })).toBe(s)
    expect(sessionReducer(s, { type: "check", now: 2001 })).toBe(s)

    // a wrong answer, then check
    s = run(s, { type: "answer", blockId: "b5", answer: ["a"], now: 3000 })
    expect(primaryButton(s)).toEqual({ label: "Check", disabled: false })
    s = run(s, { type: "check", now: 4000 })
    expect(s.blocks.b5).toMatchObject({ attempts: 1, wrongAttempts: 1, correct: false, checked: true, resolved: false })
    expect(feedbackText(s, "b5")).toBe("Move the slider to this price and compare the revenue bar.")
    // one attempt left; not edited -> the learner may move on, so the button is "Finish"
    expect(primaryButton(s)).toEqual({ label: "Finish", disabled: false })

    // edit the answer: unchecked again -> "Check"
    s = run(s, { type: "answer", blockId: "b5", answer: ["b"], now: 5000 })
    expect(primaryButton(s)).toEqual({ label: "Check", disabled: false })
    s = run(s, { type: "check", now: 6000 })
    expect(s.blocks.b5).toMatchObject({ attempts: 2, correct: true, resolved: true, score: 1, maxScore: 1 })
    expect(feedbackText(s, "b5")).toMatch(/^Right\./)
    expect(primaryButton(s)).toEqual({ label: "Finish", disabled: false })
    // a resolved block is locked
    expect(sessionReducer(s, { type: "answer", blockId: "b5", answer: ["c"], now: 6100 })).toBe(s)

    s = run(s, { type: "next", now: 7000 })
    expect(s.status).toBe("finished")
    expect(s.result).toEqual({ score: 1, maxScore: 1, durationMs: 6000 })

    expect(s.events).toEqual([
      { type: "unit_started", unitId: "u_01", at: 1000 },
      { type: "block_answered", unitId: "u_01", blockId: "b5", answer: ["a"], correct: false, score: 0, maxScore: 1, attempts: 1, timeMs: 2000, at: 4000 },
      { type: "block_answered", unitId: "u_01", blockId: "b5", answer: ["b"], correct: true, score: 1, maxScore: 1, attempts: 2, timeMs: 2000, at: 6000 },
      { type: "unit_finished", unitId: "u_01", score: 1, maxScore: 1, durationMs: 6000, at: 7000 },
    ])
    // nothing happens after the end
    expect(sessionReducer(s, { type: "next", now: 8000 })).toBe(s)
  })

  it("locks a block after max_attempts wrong answers (default 2)", () => {
    let s = run(createSession(unit), { type: "start", now: 0 }, { type: "next", now: 1 })
    s = run(s, { type: "answer", blockId: "b5", answer: ["a"], now: 2 }, { type: "check", now: 3 })
    s = run(s, { type: "answer", blockId: "b5", answer: ["c"], now: 4 }, { type: "check", now: 5 })
    expect(s.blocks.b5).toMatchObject({ attempts: 2, correct: false, resolved: true, score: 0 })
    expect(primaryButton(s).label).toBe("Finish")
    s = run(s, { type: "next", now: 6 })
    expect(s.result).toMatchObject({ score: 0, maxScore: 1 })
  })

  it("answers on the wrong step or for unknown blocks are ignored", () => {
    const s = run(createSession(unit), { type: "start", now: 0 })
    expect(sessionReducer(s, { type: "answer", blockId: "b5", answer: ["b"], now: 1 })).toBe(s)
    expect(sessionReducer(s, { type: "answer", blockId: "nope", answer: 1, now: 1 })).toBe(s)
  })

  it("is a pure reducer: the input state is not mutated", () => {
    const s0 = run(createSession(unit), { type: "start", now: 0 })
    const frozen = JSON.stringify(s0)
    sessionReducer(s0, { type: "answer", blockId: "b2", answer: 7, now: 1 })
    expect(JSON.stringify(s0)).toBe(frozen)
  })
})

describe("session: incomplete answers, hints and reveal", () => {
  it("keeps Check disabled until a cloze is complete", () => {
    let s = run(createSession(recursionUnit), { type: "start", now: 0 }, { type: "next", now: 1 })
    expect(primaryButton(s)).toEqual({ label: "Check", disabled: true })
    s = run(s, { type: "answer", blockId: "b5", answer: { i1: "1", i2: "2" }, now: 2 })
    expect(primaryButton(s).disabled).toBe(true)
    s = run(s, { type: "answer", blockId: "b5", answer: { i1: "1", i2: "2", i3: { g1: "2", g2: "6" } }, now: 3 })
    expect(primaryButton(s)).toEqual({ label: "Check", disabled: false })
    // b6 is scored too and still waiting: only b5 is checked
    s = run(s, { type: "check", now: 4 })
    expect(s.blocks.b5?.correct).toBe(true)
    expect(primaryButton(s)).toEqual({ label: "Check", disabled: true })
    s = run(s, { type: "answer", blockId: "b6", answer: ["f1", "f2", "f3"], now: 5 }, { type: "check", now: 6 })
    expect(primaryButton(s)).toEqual({ label: "Next", disabled: false })
  })

  it("reveals one hint per wrong attempt", () => {
    const u: LufUnit = JSON.parse(JSON.stringify(contractUnit))
    const c1 = u.steps[1]!.blocks[1]!
    if (c1.type !== "choice") throw new Error("fixture changed")
    c1.max_attempts = 3
    c1.feedback = { correct: "ok", wrong: "no", hints: ["h1", "h2"] }
    let s = run(createSession(u), { type: "start", now: 0 }, { type: "next", now: 1 })
    s = run(s, { type: "answer", blockId: "b3", answer: ["o1", "o2", "o3"], now: 2 })
    expect(hintsShown(s, "c1")).toEqual([])
    s = run(s, { type: "answer", blockId: "c1", answer: ["no"], now: 3 }, { type: "check", now: 4 })
    expect(hintsShown(s, "c1")).toEqual(["h1"])
    s = run(s, { type: "answer", blockId: "c1", answer: ["no"], now: 5 })
    s = run(s, { type: "check", now: 6 })
    expect(hintsShown(s, "c1")).toEqual(["h1", "h2"])
    s = run(s, { type: "answer", blockId: "c1", answer: ["yes"], now: 7 }, { type: "check", now: 8 })
    expect(hintsShown(s, "c1")).toEqual(["h1", "h2"])
    expect(s.blocks.c1?.correct).toBe(true)
  })

  it("toggles reveal blocks", () => {
    let s = run(createSession(recursionUnit), { type: "start", now: 0 }, { type: "next", now: 1 })
    expect(s.revealed.b7).toBeUndefined()
    s = run(s, { type: "toggle_reveal", blockId: "b7" })
    expect(s.revealed.b7).toBe(true)
    s = run(s, { type: "toggle_reveal", blockId: "b7" })
    expect(s.revealed.b7).toBe(false)
    expect(sessionReducer(s, { type: "toggle_reveal", blockId: "b5" })).toBe(s)
  })
})

describe("session: show_if branching", () => {
  function toBranchStep(answer: string): SessionState {
    let s = run(createSession(contractUnit), { type: "start", now: 0 }, { type: "next", now: 1 })
    s = run(
      s,
      { type: "answer", blockId: "b3", answer: ["o1", "o2", "o3"], now: 2 },
      { type: "answer", blockId: "c1", answer: [answer], now: 3 },
      { type: "check", now: 4 },
    )
    // after one wrong attempt the learner may move on
    return run(s, { type: "next", now: 5 })
  }

  it("shows the branch matching the earlier decision", () => {
    const yes = toBranchStep("yes")
    expect(yes.stepIndex).toBe(2)
    expect(ids(yes)).toEqual(["c2", "b4"])
    const no = toBranchStep("no")
    expect(ids(no)).toEqual(["c3", "b4"])
  })

  it("does not wait for hidden scored blocks and does not count them", () => {
    let s = toBranchStep("yes")
    expect(primaryButton(s)).toEqual({ label: "Check", disabled: true })
    s = run(s, { type: "answer", blockId: "c2", answer: ["accept"], now: 6 }, { type: "check", now: 7 })
    expect(primaryButton(s)).toEqual({ label: "Next", disabled: false })
    expect(s.seen.c3).toBeUndefined()
    // state_text reads correct("c2")
    expect(blockReader(s).correct("c2")).toBe(true)
    // hidden blocks do not accept answers
    expect(sessionReducer(s, { type: "answer", blockId: "c3", answer: ["offer"], now: 8 })).toBe(s)
  })

  it("treats a failing show_if as hidden", () => {
    const u: LufUnit = JSON.parse(JSON.stringify(contractUnit))
    const c2 = u.steps[2]!.blocks[0]!
    if (c2.type !== "choice") throw new Error("fixture changed")
    c2.show_if = "1 / 0 > 1"
    const s = run(createSession(u), { type: "start", now: 0 })
    expect(visibleBlocks({ ...s, stepIndex: 2 }).map((b) => b.id)).not.toContain("c2")
  })
})

describe("session: open blocks", () => {
  it("sends open blocks to grading and continues after open_graded", () => {
    let s = run(createSession(contractUnit), { type: "start", now: 0 })
    // jump through steps 1-3 quickly
    s = run(s, { type: "next", now: 1 })
    s = run(s, { type: "answer", blockId: "b3", answer: ["o1", "o2", "o3"], now: 2 }, { type: "answer", blockId: "c1", answer: ["yes"], now: 2 }, { type: "check", now: 3 }, { type: "next", now: 4 })
    s = run(s, { type: "answer", blockId: "c2", answer: ["accept"], now: 5 }, { type: "check", now: 6 }, { type: "next", now: 7 })
    expect(s.unit.steps[s.stepIndex]!.kind).toBe("reflect")
    // long_answer is scored by default, self_explain is not
    expect(primaryButton(s)).toEqual({ label: "Check", disabled: true })
    s = run(s, { type: "answer", blockId: "b5", answer: "Anna macht ein Angebot, Ben nimmt es an.", now: 8 })
    expect(primaryButton(s)).toEqual({ label: "Check", disabled: false })
    s = run(s, { type: "check", now: 9 })
    expect(primaryButton(s)).toEqual({ label: "Check", disabled: true })
    expect(pendingOpenBlocks(s)).toEqual([{ blockId: "b5", answer: "Anna macht ein Angebot, Ben nimmt es an." }])
    // locked while grading
    expect(sessionReducer(s, { type: "answer", blockId: "b5", answer: "x", now: 10 })).toBe(s)
    const before = s.events.length
    s = run(s, { type: "open_graded", blockId: "b5", score: 3, maxScore: 4, now: 11 })
    expect(s.events.length).toBe(before + 1)
    expect(s.events.at(-1)).toMatchObject({ type: "block_answered", blockId: "b5", score: 3, maxScore: 4, correct: false })
    expect(s.blocks.b5).toMatchObject({ status: "graded", resolved: true })
    expect(primaryButton(s)).toEqual({ label: "Next", disabled: false })
    // grading a block that is not waiting is ignored
    expect(sessionReducer(s, { type: "open_graded", blockId: "b5", score: 4, maxScore: 4, now: 12 })).toBe(s)

    // finish the unit
    s = run(s, { type: "next", now: 13 }, { type: "answer", blockId: "b7", answer: ["a"], now: 14 }, { type: "check", now: 15 }, { type: "next", now: 16 })
    expect(s.status).toBe("finished")
    // seen scored blocks: b3, c1, c2, b5 (rubric 4), b7; c3 stayed hidden
    expect(s.result?.maxScore).toBe(1 + 1 + 1 + 4 + 1)
    expect(s.result?.score).toBe(1 + 1 + 1 + 3 + 1)
  })

  it("passes the confidence on to the block_answered event", () => {
    let s = run(createSession(productRuleUnit), { type: "start", now: 0 }, { type: "next", now: 1 })
    s = run(s, { type: "answer", blockId: "b3", answer: [{ start: 0, end: 3 }], now: 2 }, { type: "answer", blockId: "b4", answer: "text", now: 2 })
    s = run(s, { type: "check", now: 3, confidence: "sure" })
    const ev = s.events.find((e) => e.type === "block_answered")
    expect(ev).toMatchObject({ blockId: "b3", correct: false, confidence: "sure" })
    expect(s.blocks.b4?.status).toBe("grading")
  })
})
