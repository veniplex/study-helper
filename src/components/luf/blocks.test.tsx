import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { BLOCK_TYPES, GOLDEN_UNITS, walkBlocks, type LufBlock, type LufUnit } from "@/lib/luf"
import {
  accessibleName,
  allByRole,
  blockEl,
  byRole,
  cleanupAll,
  click,
  flush,
  fullMarks,
  press,
  primary,
  primaryLabel,
  queryByRole,
  renderPlayer,
  setValue,
  solveBlock,
  visibleText,
  type Harness,
} from "./test-utils"

let errorSpy: ReturnType<typeof vi.spyOn>
let warnSpy: ReturnType<typeof vi.spyOn>
beforeEach(() => {
  errorSpy = vi.spyOn(console, "error").mockImplementation(() => {})
  warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {})
})
afterEach(() => {
  expect(errorSpy.mock.calls).toEqual([])
  expect(warnSpy.mock.calls).toEqual([])
  cleanupAll()
  vi.restoreAllMocks()
})

/** The first golden instance of every block type, with the unit it lives in. */
const samples = new Map<string, { block: LufBlock; unit: LufUnit }>()
for (const g of GOLDEN_UNITS) {
  for (const loc of walkBlocks(g.unit)) {
    if (!loc.nested && !samples.has(loc.block.type)) samples.set(loc.block.type, { block: loc.block as LufBlock, unit: g.unit })
  }
}
const sample = <T extends LufBlock["type"]>(type: T) => {
  const s = samples.get(type)
  if (!s) throw new Error(`no golden block of type ${type}`)
  return s as { block: Extract<LufBlock, { type: T }>; unit: LufUnit }
}

/** A one-step unit around one block, keeping the variables of its golden unit. */
function around(block: LufBlock, unit: LufUnit, extra: LufBlock[] = []): LufUnit {
  return { ...unit, steps: [{ id: "sx", kind: "practice", title: "Practice", blocks: [block, ...extra] }] } as LufUnit
}

const feedbackOf = (h: Harness, id: string) => h.container.querySelector(`[data-block="${id}"] .luf-feedback`) as HTMLElement

/** No unlabeled controls, unique ids, a legend for every fieldset. */
function expectAccessible(root: HTMLElement) {
  for (const el of root.querySelectorAll("input, textarea, select")) {
    expect(accessibleName(el), `unlabeled <${el.tagName.toLowerCase()}> ${el.outerHTML.slice(0, 120)}`).not.toBe("")
  }
  for (const el of root.querySelectorAll("button, [role=button]")) {
    expect(accessibleName(el), `unnamed button ${el.outerHTML.slice(0, 160)}`).not.toBe("")
  }
  const ids = [...root.querySelectorAll("[id]")].map((e) => e.id)
  expect(new Set(ids).size, "duplicate ids").toBe(ids.length)
  for (const fs of root.querySelectorAll("fieldset")) expect(fs.querySelector(":scope > legend"), "fieldset without legend").not.toBeNull()
  for (const el of root.querySelectorAll("[aria-labelledby]")) {
    for (const id of (el.getAttribute("aria-labelledby") ?? "").split(/\s+/)) expect(root.ownerDocument.getElementById(id), `aria-labelledby ${id}`).not.toBeNull()
  }
  // Interactive targets are never hidden from assistive technology.
  expect(root.querySelector("button[aria-hidden=true], input[aria-hidden=true]")).toBeNull()
}

const CLOSED = ["choice", "true_false", "cloze", "numeric", "order", "match", "categorize", "label", "table_fill", "highlight", "timeline", "stepper"] as const

describe("every closed block type: answer, check, feedback", () => {
  for (const type of CLOSED) {
    describe(type, () => {
      it("right answer: Check, then the correct state with a word and a shape", () => {
        const { block, unit } = sample(type)
        const h = renderPlayer(around(block, unit))
        const el = blockEl(h.container, block.id)
        expect(primaryLabel(h.container)).toBe("Check")
        // Nothing answered yet, except a sortable list: the order as shown is a draft answer.
        expect(primary(h.container).disabled).toBe(type !== "order" && type !== "timeline")
        solveBlock(el, block, unit)
        expect(primary(h.container).disabled).toBe(false)
        click(primary(h.container))
        const fb = feedbackOf(h, block.id)
        expect(fb.getAttribute("role")).toBe("status")
        expect(fb.getAttribute("data-verdict")).toBe("correct")
        expect(visibleText(fb)).toMatch(/^Correct/)
        expect(fb.querySelector(".luf-state svg")).not.toBeNull() // the shape
        expect(primaryLabel(h.container)).toBe("Finish")
        const ev = h.events.find((e) => e.type === "block_answered")
        expect(ev).toMatchObject({ blockId: block.id, correct: true })
        expect(h.errors).toEqual([])
        expectAccessible(h.container)
      })

      it("wrong answer: a not-correct state, then the key once the attempts are used up", () => {
        const { block, unit } = sample(type)
        const h = renderPlayer(around(block, unit))
        const el = blockEl(h.container, block.id)
        solveBlock(el, block, unit, true)
        click(primary(h.container))
        const fb = feedbackOf(h, block.id)
        expect(["wrong", "partly"]).toContain(fb.getAttribute("data-verdict"))
        expect(visibleText(fb)).toMatch(/^(Not quite|Partly right)/)
        expect(h.events.find((e) => e.type === "block_answered")).toMatchObject({ blockId: block.id, correct: false })
      })

      it("with a single attempt the key is shown once the answer is wrong", () => {
        const { block, unit } = sample(type)
        const one = { ...block, max_attempts: 1 } as LufBlock
        const h = renderPlayer(around(one, unit))
        solveBlock(blockEl(h.container, block.id), one, unit, true)
        click(primary(h.container))
        const fb = feedbackOf(h, block.id)
        expect(visibleText(fb)).toContain("Right answer")
        expect(fb.querySelector(".luf-solution li")).not.toBeNull()
        expect(primaryLabel(h.container)).toBe("Finish")
        expect(fb.textContent).not.toContain("more try")
      })
    })
  }

  it("choice (single) is a radiogroup and (multiple) a group of checkboxes", () => {
    const single = sample("choice")
    const h = renderPlayer(around(single.block, single.unit))
    const group = byRole(h.container, "radiogroup")
    const radios = allByRole(group, "radio")
    expect(radios.length).toBe(single.block.options.length)
    for (const [i, r] of radios.entries()) expect(accessibleName(r)).toContain(single.block.options[i]!.text)
    expect(allByRole(h.container, "checkbox")).toHaveLength(0)
    click(radios[0]!)
    expect(radios.map((r) => r.getAttribute("aria-checked"))).toEqual(radios.map((_, i) => (i === 0 ? "true" : "false")))
    click(radios[1]!)
    expect(radios.map((r) => r.getAttribute("aria-checked")).filter((v) => v === "true")).toHaveLength(1)
    // Roving tabindex: only the chosen radio is in the tab order.
    expect(radios.map((r) => r.tabIndex)).toEqual(radios.map((_, i) => (i === 1 ? 0 : -1)))
    // Arrow keys move the choice.
    radios[1]!.focus()
    press(radios[1]!, "ArrowDown")
    expect(allByRole(group, "radio")[2]!.getAttribute("aria-checked")).toBe("true")

    const multi = { ...single.block, multiple: true, correct: [single.block.options[0]!.id, single.block.options[1]!.id] } as LufBlock
    const h2 = renderPlayer(around(multi, single.unit))
    const boxes = allByRole(h2.container, "checkbox")
    expect(boxes.length).toBe(single.block.options.length)
    expect(allByRole(h2.container, "radio")).toHaveLength(0)
    click(boxes[0]!)
    click(boxes[1]!)
    expect(boxes.map((b) => b.getAttribute("aria-checked"))).toEqual(boxes.map((_, i) => (i < 2 ? "true" : "false")))
    click(primary(h2.container))
    expect(feedbackOf(h2, multi.id).getAttribute("data-verdict")).toBe("correct")
  })

  it("choice: number keys select, are ignored while typing, and the options carry their shortcut", () => {
    const { block, unit } = sample("choice")
    const input: LufBlock = { id: "n1", type: "numeric", prompt: "A number", answer: 1 }
    const h = renderPlayer(around(block, unit, [input]))
    const radios = allByRole(h.container, "radio")
    expect(radios[2]!.getAttribute("aria-keyshortcuts")).toBe("3")
    radios[0]!.focus()
    press(radios[0]!, "3")
    expect(allByRole(h.container, "radio")[2]!.getAttribute("aria-checked")).toBe("true")
    // Typing a digit in a text field never selects an option.
    const field = byRole(h.container, "textbox", "Your answer")
    field.focus()
    press(field, "1")
    expect(allByRole(h.container, "radio")[2]!.getAttribute("aria-checked")).toBe("true")
    expect(allByRole(h.container, "radio")[0]!.getAttribute("aria-checked")).toBe("false")
  })

  it("the hints of a choice are revealed one per wrong attempt", () => {
    const { block, unit } = sample("choice")
    const withHints = { ...block, max_attempts: 3, feedback: { ...(block.feedback ?? { correct: "Yes.", wrong: "No." }), hints: ["First hint.", "Second hint."] } } as LufBlock
    const h = renderPlayer(around(withHints, unit))
    const wrongIds = block.options.filter((o) => !block.correct.includes(o.id))
    click(h.container.querySelector(`[data-option="${wrongIds[0]!.id}"]`)!)
    click(primary(h.container))
    expect(visibleText(feedbackOf(h, block.id))).toContain("Hint 1: First hint.")
    expect(visibleText(feedbackOf(h, block.id))).not.toContain("Second hint.")
    click(h.container.querySelector(`[data-option="${wrongIds[1]?.id ?? wrongIds[0]!.id}"]`)!)
    click(primary(h.container))
    expect(visibleText(feedbackOf(h, block.id))).toContain("Hint 2: Second hint.")
  })

  it("feedback keeps its order: state, feedback text, hints, key, sources", () => {
    const { block, unit } = sample("choice")
    const full = {
      ...block,
      max_attempts: 1,
      sources: [{ chunk_id: "ch_1", material_id: "m_1", locator: "page 4" }],
      feedback: { correct: "RIGHT-TEXT", wrong: "WRONG-TEXT", hints: ["HINT-TEXT"] },
    } as LufBlock
    const h = renderPlayer(around(full, unit))
    const wrong = block.options.find((o) => !block.correct.includes(o.id))!
    click(h.container.querySelector(`[data-option="${wrong.id}"]`)!)
    click(primary(h.container))
    const text = visibleText(feedbackOf(h, block.id))
    const order = ["Not quite", "WRONG-TEXT", "Hint 1", "Right answer", "page 4"].map((s) => text.indexOf(s))
    expect(order.every((i) => i >= 0)).toBe(true)
    expect([...order].sort((a, b) => a - b)).toEqual(order)
  })

  it("Enter in a text field presses Check but never moves on or finishes the unit", () => {
    const { block, unit } = sample("numeric")
    const h = renderPlayer(around(block, unit))
    const field = h.container.querySelector("input")!
    setValue(field, "1")
    press(field, "Enter")
    expect(feedbackOf(h, block.id).getAttribute("data-verdict")).not.toBeNull()
    expect(primaryLabel(h.container)).toBe("Finish")
    press(field, "Enter")
    expect(h.events.some((e) => e.type === "unit_finished")).toBe(false)
    // Outside a field, Enter moves on.
    press(h.container.querySelector(".luf-title")!, "Enter")
    expect(h.events.some((e) => e.type === "unit_finished")).toBe(true)
  })

  it("Enter inside a multi-line answer is a line break, not Check", () => {
    const open = { id: "o1", type: "short_answer", prompt: "Say it", rubric: [{ id: "r1", text: "Says it", points: 1 }] } as LufBlock
    const h = renderPlayer(around(open, sample("numeric").unit))
    const area = h.container.querySelector("textarea")!
    setValue(area, "text")
    press(area, "Enter")
    expect(h.events.some((e) => e.type === "block_answered")).toBe(false)
    expect(primaryLabel(h.container)).toBe("Check")
  })

  it("numeric: unit in the label, decimal comma accepted, wrong value shows the error text", () => {
    const { block, unit } = sample("numeric")
    const h = renderPlayer(around(block, unit))
    expect(byRole(h.container, "textbox", block.unit ? `Your answer in ${block.unit}` : "Your answer")).toBeTruthy()
    setValue(h.container.querySelector("input")!, "999999")
    click(primary(h.container))
    expect(h.container.querySelector(".bp-field--error .bp-field__hint")?.textContent).toContain("Not quite")
    expect(h.container.querySelector("input")!.getAttribute("aria-invalid")).toBe("true")
  })

  it("cloze: chip bank for gaps with options, inline inputs otherwise", () => {
    const withOptions = GOLDEN_UNITS.flatMap((g) => walkBlocks(g.unit).map((l) => ({ block: l.block as LufBlock, unit: g.unit }))).find(
      (s) => s.block.type === "cloze" && Object.values(s.block.gaps).some((gap) => gap.options),
    )
    expect(withOptions).toBeTruthy()
    const h = renderPlayer(around(withOptions!.block, withOptions!.unit))
    const gap = h.container.querySelector<HTMLElement>(".luf-gap")!
    expect(gap.getAttribute("aria-label")).toMatch(/^Gap 1 of 1: empty$/)
    expect(allByRole(h.container, "button", /./).some((b) => b.closest(".luf-cloze__bank"))).toBe(true)
    const bank = h.container.querySelector(".luf-cloze__bank")!
    const chip = bank.querySelector("button")!
    click(chip)
    expect(h.container.querySelector(".luf-gap")!.textContent).toBe(chip.textContent)

    const inline = sample("cloze")
    const noOptions = { ...inline.block, template: "A {{g1}} b", gaps: { g1: { accept: ["word"] } } } as LufBlock
    const h2 = renderPlayer(around(noOptions, inline.unit))
    setValue(byRole(h2.container, "textbox", "Gap 1 of 1: empty"), "Word")
    click(primary(h2.container))
    expect(feedbackOf(h2, noOptions.id).getAttribute("data-verdict")).toBe("correct") // case-insensitive
  })
})

describe("the four drag-based blocks have a non-drag alternative", () => {
  it("order: move buttons reorder, announce and respect the ends; a drag handle exists as well", () => {
    const { block, unit } = sample("order")
    const h = renderPlayer(around(block, unit))
    const list = () => [...h.container.querySelectorAll(".luf-sortable__item .luf-sortable__text")].map((x) => x.textContent!)
    const before = list()
    expect(before).toHaveLength(block.items.length)
    expect(before).not.toEqual(block.correct_order.map((id) => block.items.find((i) => i.id === id)!.text)) // never starts solved
    expect(primary(h.container).disabled).toBe(false) // the list as shown is a draft answer
    const first = before[0]!
    // The first item cannot move up: aria-disabled, and clicking does nothing.
    const up = byRole(h.container, "button", `Move ${first} up`)
    expect(up.getAttribute("aria-disabled")).toBe("true")
    click(up)
    expect(list()).toEqual(before)
    click(byRole(h.container, "button", `Move ${first} down`))
    expect(list()[1]).toBe(first)
    expect(visibleText(byRole(h.container, "status", /moved to position/))).toBe(`${first} moved to position 2 of ${before.length}`)
    expect(byRole(h.container, "button", `Drag ${first}`)).toBeTruthy()
    expect(byRole(h.container, "button", `Drag ${first}`).getAttribute("aria-roledescription")).toBe("sortable")
    // The list is named by the prompt.
    expect(h.container.querySelector("ol.luf-sortable")!.getAttribute("aria-labelledby")).toBeTruthy()
    expectAccessible(h.container)
  })

  it("timeline: horizontal row with earlier/later buttons, dates after checking", () => {
    const { block, unit } = sample("timeline")
    const h = renderPlayer(around(block, unit))
    expect(h.container.querySelector(".luf-sortable")!.getAttribute("data-horizontal")).toBe("true")
    const texts = [...h.container.querySelectorAll(".luf-sortable__text")].map((x) => x.textContent!)
    click(byRole(h.container, "button", `Move ${texts[0]} later`))
    expect([...h.container.querySelectorAll(".luf-sortable__text")][1]!.textContent).toBe(texts[0])
    expect(byRole(h.container, "status", /moved to position/)).toBeTruthy()
    solveBlock(blockEl(h.container, block.id), block, unit)
    click(primary(h.container))
    expect(feedbackOf(h, block.id).getAttribute("data-verdict")).toBe("correct")
    if (block.dates) {
      const date = Object.values(block.dates)[0]!
      expect(visibleText(blockEl(h.container, block.id))).toContain(date)
    }
    expect(visibleText(blockEl(h.container, block.id))).toContain("In place")
  })

  it("match: select then place works from either side and a pair can be removed", () => {
    const { block, unit } = sample("match")
    const h = renderPlayer(around(block, unit))
    const [leftCol, rightCol] = h.container.querySelectorAll(".luf-match__col") as unknown as HTMLElement[]
    const left = allByRole(leftCol!, "button", /./).filter((b) => b.classList.contains("bp-chip"))
    const right = allByRole(rightCol!, "button", /./)
    // Left first.
    click(left[0]!)
    expect(left[0]!.getAttribute("aria-pressed")).toBe("true")
    click(right[1]!)
    expect(left[0]!.getAttribute("aria-pressed")).toBe("false")
    expect(visibleText(byRole(h.container, "status", /paired with/))).toBe(`${block.left[0]!.text} paired with ${block.right[1]!.text}`)
    // Right first.
    click(right[2]!)
    expect(right[2]!.getAttribute("aria-pressed")).toBe("true")
    click(left[1]!)
    expect(visibleText(leftCol!)).toContain(block.right[2]!.text)
    // Re-pairing a used right item moves it.
    click(left[2]!)
    click(right[1]!)
    expect(visibleText(left[0]!)).not.toContain(block.right[1]!.text)
    // Remove a pair with its button.
    click(byRole(h.container, "button", `Remove pair of ${block.left[2]!.text}`))
    expect(queryByRole(h.container, "button", `Remove pair of ${block.left[2]!.text}`)).toBeNull()
    expectAccessible(h.container)
  })

  it("categorize: select an item, place it with the bucket button, take it back", () => {
    const { block, unit } = sample("categorize")
    const h = renderPlayer(around(block, unit))
    const item = block.items[0]!
    const bucket = block.buckets[0]!
    const pool = h.container.querySelector(".luf-cat__pool")!
    // No "Place here" button before an item is selected.
    expect([...h.container.querySelectorAll("button")].some((b) => b.textContent!.startsWith("Place here"))).toBe(false)
    click([...pool.querySelectorAll("button")].find((b) => b.textContent === item.text)!)
    expect(visibleText(h.container)).toContain(`${item.text} selected.`)
    const place = byRole(h.container, "button", new RegExp(`^Place here Place ${item.text} in ${bucket.text}$`))
    click(place)
    expect(visibleText(byRole(h.container, "status", /placed in/))).toBe(`${item.text} placed in ${bucket.text}`)
    const tile = h.container.querySelector<HTMLElement>(`.luf-cat__bucket[aria-label="${bucket.text}"]`)!
    expect(visibleText(tile)).toContain(item.text)
    expect(document.activeElement?.textContent).toBe(item.text) // focus returns to the moved item
    click([...tile.querySelectorAll("button")].find((b) => b.textContent === item.text)!)
    click(byRole(h.container, "button", `Take back ${item.text}`))
    expect(visibleText(h.container.querySelector(".luf-cat__pool")!)).toContain(item.text)
    expectAccessible(h.container)
  })
})

describe("display and dynamic blocks", () => {
  it("text: bold, italic, lists, inline code, LaTeX; no raw HTML", () => {
    const { unit } = sample("text")
    const md: LufBlock = { id: "t1", type: "text", md: "**bold** and *it* and `code`\n\n- one\n- two\n\nInline $e^{i\\pi}$ and\n\n$$\n\\frac{1}{3}\n$$" }
    const h = renderPlayer(around(md, unit))
    const el = blockEl(h.container, "t1")
    expect(el.querySelector("strong")?.textContent).toBe("bold")
    expect(el.querySelector("em")?.textContent).toBe("it")
    expect(el.querySelector("code")?.textContent).toBe("code")
    expect([...el.querySelectorAll("li")].map((l) => l.textContent)).toEqual(["one", "two"])
    expect(el.querySelector(".katex")).not.toBeNull()
    expect(el.querySelector(".katex-display")).not.toBeNull()
  })

  it("text: latex can be switched off", () => {
    const { unit } = sample("text")
    const md: LufBlock = { id: "t1", type: "text", md: "Price is $5 and $6." }
    const h = renderPlayer(around(md, unit), { latex: false })
    expect(blockEl(h.container, "t1").querySelector(".katex")).toBeNull()
    expect(visibleText(blockEl(h.container, "t1"))).toContain("$5 and $6")
  })

  it("callout: the tone gets a word, and it is a note, not an alert", () => {
    const { unit } = sample("text")
    const tones = ["info", "success", "warning", "danger"] as const
    const blocks = tones.map((tone) => ({ id: `c_${tone}`, type: "callout", tone, md: `Body ${tone}` }) as LufBlock)
    const h = renderPlayer({ ...unit, steps: [{ id: "sx", kind: "intro", title: "T", blocks }] } as LufUnit)
    const words = tones.map((tone) => blockEl(h.container, `c_${tone}`).querySelector("strong")!.textContent)
    expect(words).toEqual(["Note", "Tip", "Careful", "Important"])
    for (const tone of tones) expect(blockEl(h.container, `c_${tone}`).querySelector(".bp-banner")!.getAttribute("role")).toBe("note")
    expect(h.container.querySelector(".bp-banner--danger")).not.toBeNull()
  })

  it("formula renders display math", () => {
    const { block, unit } = sample("formula")
    const h = renderPlayer(around(block, unit))
    expect(blockEl(h.container, block.id).querySelector(".katex-display")).not.toBeNull()
  })

  it("code is read only, shows line numbers and marks highlighted lines with a word for screen readers", () => {
    const { block, unit } = sample("code")
    const h = renderPlayer(around(block, unit))
    const el = blockEl(h.container, block.id)
    expect(byRole(el, "region", `Code, ${block.language}`).tabIndex).toBe(0)
    expect(el.querySelectorAll(".luf-code__line")).toHaveLength(block.code.split("\n").length)
    const marked = el.querySelectorAll('.luf-code__line[data-highlight="true"]')
    expect(marked).toHaveLength(block.highlight_lines?.length ?? 0)
    for (const m of marked) expect(m.textContent).toContain("Highlighted:")
    expect(el.querySelector("textarea, input")).toBeNull()
  })

  it("table: column headers and a labelled, focusable region", () => {
    const { block, unit } = sample("table")
    const h = renderPlayer(around(block, unit))
    const el = blockEl(h.container, block.id)
    expect(byRole(el, "region", "Reference table").tabIndex).toBe(0)
    expect([...el.querySelectorAll("th[scope=col]")].map((x) => x.textContent)).toEqual(block.columns)
    expect(el.querySelectorAll("tbody tr")).toHaveLength(block.rows.length)
  })

  it("reveal: a button with aria-expanded toggles its content", () => {
    const { block, unit } = sample("reveal")
    const h = renderPlayer(around(block, unit))
    const el = blockEl(h.container, block.id)
    const btn = byRole(el, "button", block.label)
    expect(btn.getAttribute("aria-expanded")).toBe("false")
    expect(el.querySelector(".luf-reveal__panel")!.hasAttribute("hidden")).toBe(true)
    click(btn)
    expect(btn.getAttribute("aria-expanded")).toBe("true")
    expect(btn.getAttribute("aria-controls")).toBe(el.querySelector(".luf-reveal__panel")!.id)
    expect(el.querySelector(".luf-reveal__panel")!.hasAttribute("hidden")).toBe(false)
    expect(el.querySelector(".luf-reveal__panel")!.textContent!.length).toBeGreaterThan(0)
    click(btn)
    expect(btn.getAttribute("aria-expanded")).toBe("false")
  })

  it("slider, meter, value and state_text follow the variable; the plot describes itself", () => {
    const { block: plot, unit } = sample("plot")
    const slider = [...walkBlocks(unit)].map((l) => l.block).find((b) => b.type === "slider")!
    const value = [...walkBlocks(unit)].map((l) => l.block).find((b) => b.type === "value")
    const stateText = [...walkBlocks(unit)].map((l) => l.block).find((b) => b.type === "state_text")
    const all = [...walkBlocks(unit)].filter((l) => !l.nested && l.stepIndex === walkBlocks(unit).find((x) => x.block.id === plot.id)!.stepIndex).map((l) => l.block as LufBlock)
    const h = renderPlayer({ ...unit, steps: [{ id: "sx", kind: "explore", title: "Explore", blocks: all }] } as LufUnit)
    const el = h.container
    expect(value).toBeTruthy()
    expect(stateText).toBeTruthy()
    const svg = byRole(el, "img", /^Line chart:/)
    expect(svg.tagName.toLowerCase()).toBe("svg")
    const desc = el.ownerDocument.getElementById(svg.getAttribute("aria-describedby")!)!.textContent!
    expect(desc).toMatch(/lowest value .* highest value .* Current value at/)
    const marker = () => svg.querySelector(".luf-plot__marker")!.getAttribute("cy")
    const before = marker()
    expect(svg.querySelectorAll("path")).toHaveLength(plot.series.length)
    expect(svg.querySelectorAll("text").length).toBeGreaterThan(5) // axis labels and ticks
    const range = byRole(el, "slider")
    setValue(range, String(Math.max(Number((slider as { min: number }).min), Number((range as HTMLInputElement).value) + 4)))
    expect(marker()).not.toBe(before)
    expect(el.ownerDocument.getElementById(svg.getAttribute("aria-describedby")!)!.textContent).not.toBe(desc)
    expect(el.querySelector(".luf-state-text")!.textContent!.length).toBeGreaterThan(0)
    expect(el.querySelector(".luf-value .bp-stat__value")!.textContent).toBeTruthy()
    expectAccessible(el)
  })

  it("a plot with two series uses different line styles and a legend", () => {
    const { unit } = sample("plot")
    const two: LufBlock = {
      id: "p2",
      type: "plot",
      x: { var: "V", min: 2, max: 20 },
      series: [{ expr: "k / V", label: "Pressure" }, { expr: "V * 2", label: "Twice the volume" }],
      marker_expr: "pressure",
    }
    const h = renderPlayer(around(two, unit))
    const paths = [...h.container.querySelectorAll("svg.luf-plot__svg path")]
    expect(paths).toHaveLength(2)
    expect(paths[0]!.getAttribute("stroke-dasharray")).toBeNull()
    expect(paths[1]!.getAttribute("stroke-dasharray")).toBeTruthy()
    expect([...h.container.querySelectorAll(".luf-plot__legend li")].map((l) => l.textContent)).toEqual(["Pressure", "Twice the volume", "Current value"])
  })
})

describe("accessibility smoke: every one of the 28 block types", () => {
  for (const type of BLOCK_TYPES) {
    it(`${type}: controls are named, ids unique, groups labelled`, async () => {
      const { block, unit } = sample(type)
      const h = renderPlayer(around(block, unit), { gradeOpenBlock: async (b) => fullMarks(b), onSpeak: async () => "spoken" })
      expect(h.container.querySelector(`[data-block="${block.id}"]`)).not.toBeNull()
      expectAccessible(h.container)
      if (type !== "text") {
        // After the interaction too: feedback, marks and results must stay labelled.
        solveBlock(blockEl(h.container, block.id), block, unit, true)
        if (!primary(h.container).disabled && primaryLabel(h.container) === "Check") click(primary(h.container))
        await flush()
        expectAccessible(h.container)
      }
    })
  }
})
