import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { GOLDEN_UNITS, walkBlocks, type LufBlock, type LufUnit, type OpenBlock } from "@/lib/luf"
import {
  allByRole,
  blockEl,
  byRole,
  cleanupAll,
  click,
  flush,
  fullMarks,
  primary,
  primaryLabel,
  queryByRole,
  renderPlayer,
  setValue,
  visibleText,
} from "./test-utils"
import { gradeResultSchema, normalizeScore, parseGradeResult, selfGradeScore } from "./grading"
import type { GradeResult, GradingRecord } from "./types"

let errorSpy: ReturnType<typeof vi.spyOn>
beforeEach(() => {
  errorSpy = vi.spyOn(console, "error").mockImplementation(() => {})
})
afterEach(() => {
  expect(errorSpy.mock.calls).toEqual([])
  cleanupAll()
  vi.restoreAllMocks()
})

function find(type: string, unitName: string) {
  const g = GOLDEN_UNITS.find((x) => x.name === unitName)!
  const b = walkBlocks(g.unit).find((l) => l.block.type === type)!.block as LufBlock
  return { block: b as OpenBlock, unit: { ...g.unit, steps: [{ id: "sx", kind: "practice", title: "Practice", blocks: [b] }] } as LufUnit }
}

const deferred = <T,>() => {
  let resolve!: (v: T) => void
  let reject!: (e: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const partial = (block: OpenBlock, extra: Partial<GradeResult> = {}): GradeResult => ({
  block_id: block.id,
  score: 3,
  max_score: 4,
  criteria: [
    { id: "r1", status: "met", points: 1, evidence: "ein Angebot" },
    { id: "r2", status: "met", points: 1, evidence: "Einverstanden" },
    { id: "r3", status: "partly", points: 1, evidence: "ein Vertrag" },
  ],
  feedback: { right: "RIGHT-TEXT", missing: "MISSING-TEXT", wrong: "WRONG-TEXT" },
  sources: [{ chunk_id: "ch_1", material_id: "m_1", locator: "Folie 3" }],
  confidence: 0.82,
  ...extra,
})

describe("open blocks: grader", () => {
  it("shows a Skeleton while waiting, then points, criteria with quotes, feedback in order and sources", async () => {
    const { block, unit } = find("long_answer", "contract")
    const d = deferred<GradeResult>()
    const grade = vi.fn(() => d.promise)
    const records: GradingRecord[] = []
    const h = renderPlayer(unit, { gradeOpenBlock: grade, onGrading: (r) => records.push(r) })
    const area = byRole(h.container, "textbox", "Your answer")
    expect(primary(h.container).disabled).toBe(true)
    setValue(area, "Es gibt ein Angebot und Einverstanden.")
    expect(primary(h.container).disabled).toBe(false)
    click(primary(h.container))
    await flush()

    // Waiting: skeleton, status text, answer locked, primary disabled.
    expect(grade).toHaveBeenCalledTimes(1)
    const call = grade.mock.calls[0] as unknown as [OpenBlock, string]
    expect(call[0].id).toBe(block.id)
    expect(call[1]).toBe("Es gibt ein Angebot und Einverstanden.")
    const el = blockEl(h.container, block.id)
    expect(visibleText(el)).toContain("Checking your answer against the criteria")
    expect(el.querySelectorAll(".bp-skel").length).toBeGreaterThan(0)
    expect(el.querySelector(".luf-grading")!.getAttribute("aria-busy")).toBe("true")
    expect(el.querySelector("textarea")!.readOnly).toBe(true)
    expect(primary(h.container).disabled).toBe(true)
    expect(h.events.filter((e) => e.type === "block_answered")).toHaveLength(0)

    d.resolve(partial(block))
    await flush()
    const text = visibleText(el)
    expect(el.querySelector(".bp-skel")).toBeNull()
    expect(text).toContain("3 of 4 points")
    // Per criterion: status word, points, quoted evidence.
    const rows = [...el.querySelectorAll(".luf-rubric__row")]
    expect(rows).toHaveLength(block.rubric.length)
    expect(visibleText(rows[0]!)).toContain("Met")
    expect(visibleText(rows[0]!)).toContain("1 of 1 points")
    expect(rows[0]!.querySelector("blockquote")!.textContent).toBe("ein Angebot")
    expect(visibleText(rows[2]!)).toContain("Partly met")
    expect(visibleText(rows[2]!)).toContain("1 of 2 points")
    // Fixed order: right, missing, wrong, source.
    const order = ["What was right", "RIGHT-TEXT", "What is missing", "MISSING-TEXT", "What is wrong", "WRONG-TEXT", "Folie 3"].map((s) => text.indexOf(s))
    expect(order.every((i) => i >= 0)).toBe(true)
    expect([...order].sort((a, b) => a - b)).toEqual(order)
    expect(el.querySelector(".bp-source")).not.toBeNull()
    // Reported to the reducer and to the caller.
    expect(h.events.find((e) => e.type === "block_answered")).toMatchObject({ blockId: block.id, score: 3, maxScore: 4, correct: false })
    expect(records).toEqual([expect.objectContaining({ blockId: block.id, by: "ai", score: 3, maxScore: 4 })])
    expect(primaryLabel(h.container)).toBe("Finish")
    // No dispute button without a callback.
    expect(queryByRole(el, "button", "I disagree with this grading")).toBeNull()
  })

  it("offers a dispute action that only calls back", async () => {
    const { block, unit } = find("long_answer", "contract")
    const onDispute = vi.fn()
    const h = renderPlayer(unit, { gradeOpenBlock: async () => partial(block), onDispute })
    setValue(byRole(h.container, "textbox", "Your answer"), "Antwort")
    click(primary(h.container))
    await flush()
    click(byRole(h.container, "button", "I disagree with this grading"))
    expect(onDispute).toHaveBeenCalledWith(block.id, expect.objectContaining({ block_id: block.id }))
    expect(visibleText(blockEl(h.container, block.id))).toContain("Dispute noted")
    expect(queryByRole(h.container, "button", "I disagree with this grading")).toBeNull()
  })

  it("low confidence: shows the rubric and lets the learner self-grade, with the suggestion as a reference", async () => {
    const { block, unit } = find("long_answer", "contract")
    const records: GradingRecord[] = []
    const h = renderPlayer(unit, { gradeOpenBlock: async () => partial(block, { confidence: 0.4 }), onGrading: (r) => records.push(r) })
    setValue(byRole(h.container, "textbox", "Your answer"), "Antwort")
    click(primary(h.container))
    await flush()
    const el = blockEl(h.container, block.id)
    expect(visibleText(el)).toContain("The automatic grading was not sure. Please grade this answer yourself.")
    expect(visibleText(el)).not.toContain("RIGHT-TEXT") // the AI score is not presented as final
    expect(visibleText(el)).toContain("Automatic grading suggests: Met.")
    expect(h.events.filter((e) => e.type === "block_answered")).toHaveLength(0)
    expect(primary(h.container).disabled).toBe(true)

    // One group per criterion, three chips each.
    const groups = allByRole(el, "group").filter((g) => g.tagName === "FIELDSET" && g.classList.contains("luf-selfgrade__criterion"))
    expect(groups).toHaveLength(block.rubric.length)
    const confirm = byRole(el, "button", "Confirm my grading") as HTMLButtonElement
    expect(confirm.disabled).toBe(true)
    click(byRole(groups[0]!, "button", "Met"))
    click(byRole(groups[1]!, "button", "Partly met"))
    expect(confirm.disabled).toBe(true)
    click(byRole(groups[2]!, "button", "Missing"))
    expect(byRole(groups[0]!, "button", "Met").getAttribute("aria-pressed")).toBe("true")
    expect(confirm.disabled).toBe(false)
    click(confirm)
    await flush()
    // met = 1, partly = 0.5, missing = 0
    expect(h.events.find((e) => e.type === "block_answered")).toMatchObject({ blockId: block.id, score: 1.5, maxScore: 4, correct: false })
    expect(visibleText(el)).toContain("1.5 of 4 points")
    expect(visibleText(el)).toContain("Graded by you")
    expect(records[0]).toMatchObject({ by: "self", reason: "low_confidence", score: 1.5, ratings: { r1: "met", r2: "partly", r3: "missing" } })
    expect(records[0]!.result).toBeTruthy()
    expect(primaryLabel(h.container)).toBe("Finish")
  })

  it("grader failure falls back to self-grading and is reported", async () => {
    const { block, unit } = find("long_answer", "contract")
    const h = renderPlayer(unit, { gradeOpenBlock: () => Promise.reject(new Error("model unreachable")) })
    setValue(byRole(h.container, "textbox", "Your answer"), "Antwort")
    click(primary(h.container))
    await flush()
    const el = blockEl(h.container, block.id)
    expect(visibleText(el)).toContain("Automatic grading did not work, so you grade this answer yourself.")
    expect(h.errors).toEqual([{ code: "grading_failed", blockId: block.id, message: "model unreachable" }])
    expect(el.querySelector(".bp-skel")).toBeNull()
    for (const g of el.querySelectorAll(".luf-selfgrade__criterion")) click(byRole(g as HTMLElement, "button", "Met"))
    click(byRole(el, "button", "Confirm my grading"))
    expect(h.events.find((e) => e.type === "block_answered")).toMatchObject({ score: 4, maxScore: 4, correct: true })
    expect(primaryLabel(h.container)).toBe("Finish")
  })

  it("a malformed grader result is treated as a failure", async () => {
    const { unit } = find("long_answer", "contract")
    const h = renderPlayer(unit, { gradeOpenBlock: (async () => ({ score: "lots" })) as never })
    setValue(byRole(h.container, "textbox", "Your answer"), "Antwort")
    click(primary(h.container))
    await flush()
    expect(h.errors[0]).toMatchObject({ code: "grading_failed" })
    expect(visibleText(h.container)).toContain("grade this answer yourself")
  })

  it("without a grader the learner self-grades", async () => {
    const { block, unit } = find("long_answer", "contract")
    const h = renderPlayer(unit)
    setValue(byRole(h.container, "textbox", "Your answer"), "Antwort")
    click(primary(h.container))
    await flush()
    expect(visibleText(blockEl(h.container, block.id))).toContain("Automatic grading is not available")
    expect(h.errors).toEqual([])
  })

  it("is graded once per check even in StrictMode", async () => {
    const { block, unit } = find("long_answer", "contract")
    const grade = vi.fn(async () => partial(block))
    const h = renderPlayer(unit, { gradeOpenBlock: grade })
    setValue(byRole(h.container, "textbox", "Your answer"), "Antwort")
    click(primary(h.container))
    await flush()
    await flush()
    expect(grade).toHaveBeenCalledTimes(1)
  })
})

describe("open blocks: editors", () => {
  it("short answer shows the character budget", () => {
    const { block, unit } = find("short_answer", "product-rule")
    const h = renderPlayer(unit)
    const el = blockEl(h.container, block.id)
    const area = byRole(el, "textbox", "Your answer") as HTMLTextAreaElement
    const max = (block as { max_chars?: number }).max_chars
    if (max) {
      expect(area.maxLength).toBe(max)
      setValue(area, "abc")
      expect(visibleText(el)).toContain(`3 of ${max} characters`)
    }
  })

  it("code answer is a plain monospace textarea with the starter code and the expected behaviour", () => {
    const { block, unit } = find("code_answer", "code-review")
    const h = renderPlayer(unit)
    const el = blockEl(h.container, block.id)
    const area = byRole(el, "textbox", /^Your code in/) as HTMLTextAreaElement
    expect(area.classList.contains("luf-mono")).toBe(true)
    expect(area.getAttribute("spellcheck")).toBe("false")
    const starter = (block as { starter?: string }).starter
    if (starter) expect(area.value).toBe(starter)
    expect(el.querySelectorAll("textarea")).toHaveLength(1)
    // Typing a Tab never traps focus: the field does not capture it.
    const ev = new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true })
    area.dispatchEvent(ev)
    expect(ev.defaultPrevented).toBe(false)
  })

  it("self explain is not graded: it records the answer and offers the key points", async () => {
    const { block, unit } = find("self_explain", "contract")
    const grade = vi.fn(async () => fullMarks(block))
    const h = renderPlayer(unit, { gradeOpenBlock: grade })
    const el = blockEl(h.container, block.id)
    expect(queryByRole(el, "button", "Compare with the key points")).toBeNull()
    setValue(byRole(el, "textbox", "Your answer"), "Because the acceptance must match the offer.")
    const btn = byRole(el, "button", "Compare with the key points")
    expect(btn.getAttribute("aria-expanded")).toBe("false")
    click(btn)
    expect(btn.getAttribute("aria-expanded")).toBe("true")
    expect(visibleText(el)).toContain(block.rubric[0]!.text)
    expect(grade).not.toHaveBeenCalled()
    expect(h.events.filter((e) => e.type === "block_answered")).toHaveLength(0)
    expect(primaryLabel(h.container)).toBe("Finish")
  })

  it("'Speak instead' exists only with the capability and appends the transcript", async () => {
    const { block, unit } = find("self_explain", "contract")
    const none = renderPlayer(unit)
    expect(queryByRole(none.container, "button", "Speak instead")).toBeNull()
    cleanupAll()
    const onSpeak = vi.fn(async () => "spoken words")
    const h = renderPlayer(unit, { onSpeak })
    const el = blockEl(h.container, block.id)
    setValue(byRole(el, "textbox", "Your answer"), "Typed.")
    click(byRole(el, "button", "Speak instead"))
    await flush()
    expect(onSpeak).toHaveBeenCalledWith({ blockId: block.id, locale: "en" })
    expect((byRole(el, "textbox", "Your answer") as HTMLTextAreaElement).value).toBe("Typed. spoken words")
  })
})

describe("grading helpers", () => {
  const block = find("long_answer", "contract").block

  it("validates grader output at runtime", () => {
    expect(parseGradeResult(partial(block))).not.toBeNull()
    expect(parseGradeResult({ ...partial(block), confidence: 2 })).toBeNull()
    expect(parseGradeResult({ ...partial(block), criteria: [{ id: "r1", status: "great", points: 1, evidence: null }] })).toBeNull()
    expect(parseGradeResult(null)).toBeNull()
    expect(gradeResultSchema.safeParse(partial(block, { feedback: { right: null, missing: null, wrong: null } })).success).toBe(true)
  })

  it("scales a grader score onto the rubric total and scores self gradings", () => {
    expect(normalizeScore(block, partial(block, { score: 3, max_score: 6 }))).toEqual({ score: 2, maxScore: 4 })
    expect(normalizeScore(block, partial(block, { score: 9, max_score: 4 })).score).toBe(4)
    expect(selfGradeScore(block, { r1: "met", r2: "partly", r3: "partly" })).toBe(2.5)
    expect(selfGradeScore(block, {})).toBe(0)
  })
})
