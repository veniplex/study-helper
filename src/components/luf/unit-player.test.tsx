import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { GOLDEN_UNITS, validateUnit, walkBlocks, type LufUnit } from "@/lib/luf"
import { elasticityUnit } from "@/lib/luf/examples"
import {
  allByRole,
  blockEl,
  byRole,
  cleanupAll,
  click,
  flush,
  fullMarks,
  playUnit,
  press,
  primary,
  primaryLabel,
  renderPlayer,
  setValue,
  visibleText,
} from "./test-utils"

let errorSpy: ReturnType<typeof vi.spyOn>
let warnSpy: ReturnType<typeof vi.spyOn>

beforeEach(() => {
  errorSpy = vi.spyOn(console, "error").mockImplementation(() => {})
  warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {})
})
afterEach(() => {
  cleanupAll()
  vi.restoreAllMocks()
})

describe("the 5.1 elasticity unit, from JSON alone", () => {
  it("plays end to end: slider moves both meters, Check then Finish, events and score", async () => {
    const h = renderPlayer(elasticityUnit)
    const root = h.container

    // Head: badge, step counter, step title, unit goal, source.
    expect(visibleText(root)).toContain("Interactive unit")
    expect(visibleText(root)).toContain("Step 1 of 2")
    expect(visibleText(byRole(root, "region", "Elasticity playground").querySelector("h2")!)).toBe("Move the price")
    expect(visibleText(root)).toContain("Predict how revenue reacts to a price change.")
    expect(visibleText(root)).toContain("slides 10–14")
    expect(primaryLabel(root)).toBe("Next")

    // The slider shows the formatted value and drives both meters.
    const slider = byRole(root, "slider", "Price per cup: €3") as HTMLInputElement
    expect(slider.getAttribute("aria-valuetext")).toBe("€3")
    const meters = () => allByRole(root, "progressbar").map((m) => m.getAttribute("aria-valuenow"))
    expect(meters()).toEqual(["80", "80"]) // 80 cups of 100, 240 of 300
    expect(visibleText(root)).toContain("€240")
    setValue(slider, "5")
    expect(meters()).toEqual(["60", "100"]) // 60 cups, 300 of 300
    expect(visibleText(root)).toContain("€300")
    expect(byRole(root, "slider").getAttribute("aria-valuetext")).toBe("€5")

    // Next moves to the check step and focuses its title.
    click(primary(root))
    expect(visibleText(root)).toContain("Step 2 of 2")
    expect(document.activeElement?.textContent).toBe("Check yourself")
    expect(primaryLabel(root)).toBe("Check")
    expect(primary(root).disabled).toBe(true)

    // Single choice is a radiogroup; pick the right option and check.
    const group = byRole(root, "radiogroup", "At which price does the café earn the most?")
    const radios = allByRole(group, "radio")
    expect(radios.map((r) => r.getAttribute("aria-checked"))).toEqual(["false", "false", "false"])
    click(radios[1]!)
    expect(radios[1]!.getAttribute("aria-checked")).toBe("true")
    expect(primary(root).disabled).toBe(false)
    click(primary(root))
    expect(visibleText(blockEl(root, "b5"))).toContain("Correct")
    expect(visibleText(blockEl(root, "b5"))).toContain("Revenue peaks where demand turns")
    expect(primaryLabel(root)).toBe("Finish")

    click(primary(root))
    expect(visibleText(root)).toContain("Unit finished")
    expect(visibleText(root)).toContain("1 of 1")
    expect(visibleText(root)).toContain("100%")

    expect(h.events.map((e) => e.type)).toEqual(["unit_started", "block_answered", "unit_finished"])
    expect(h.events[1]).toMatchObject({ blockId: "b5", answer: ["b"], correct: true, score: 1, maxScore: 1, attempts: 1 })
    expect(h.events[2]).toMatchObject({ unitId: "u_01", score: 1, maxScore: 1 })
    expect(h.errors).toEqual([])
    expect(errorSpy).not.toHaveBeenCalled()
    expect(warnSpy).not.toHaveBeenCalled()
  })

  it("a wrong answer shows word and shape, a hint-free retry message, and Next stays available", () => {
    const h = renderPlayer(elasticityUnit)
    click(primary(h.container)) // step 1 -> 2
    const group = byRole(h.container, "radiogroup")
    click(allByRole(group, "radio")[0]!)
    click(primary(h.container))
    const text = visibleText(blockEl(h.container, "b5"))
    expect(text).toContain("Not quite")
    expect(text).toContain("Move the slider to this price")
    expect(text).toContain("one more try")
    expect(allByRole(group, "radio")[0]!.textContent).toContain("Not quite") // state word inside the option
    expect(primaryLabel(h.container)).toBe("Finish")
    // Editing the answer brings Check back.
    click(allByRole(group, "radio")[1]!)
    expect(primaryLabel(h.container)).toBe("Check")
    click(primary(h.container))
    expect(visibleText(blockEl(h.container, "b5"))).toContain("Correct")
    expect(h.events.filter((e) => e.type === "block_answered")).toHaveLength(2)
  })

  it("number keys pick an option and Enter on a chosen option presses the primary button", () => {
    const h = renderPlayer(elasticityUnit)
    click(primary(h.container))
    const group = byRole(h.container, "radiogroup")
    const first = allByRole(group, "radio")[0]!
    first.focus()
    press(first, "2")
    expect(allByRole(group, "radio")[1]!.getAttribute("aria-checked")).toBe("true")
    expect(document.activeElement).toBe(allByRole(group, "radio")[1])
    press(document.activeElement!, "Enter")
    expect(visibleText(blockEl(h.container, "b5"))).toContain("Correct")
  })
})

describe("golden units", () => {
  for (const g of GOLDEN_UNITS) {
    it(`${g.name} (${g.field}) renders every step and plays to the end without errors or warnings`, async () => {
      const unit = JSON.parse(JSON.stringify(g.unit)) as LufUnit
      expect(validateUnit(unit).ok).toBe(true)
      const h = renderPlayer(unit, {
        gradeOpenBlock: async (block) => fullMarks(block),
        // eslint-disable-next-line @next/next/no-img-element
        renderFigure: (id, alt) => <img src={`/api/figures/${id}`} alt={alt} />,
      })
      const steps = await playUnit(h, unit)
      expect(steps).toBeGreaterThanOrEqual(2)
      const last = h.events[h.events.length - 1]
      expect(last?.type).toBe("unit_finished")
      if (last?.type === "unit_finished") expect(last.score).toBe(last.maxScore)
      expect(h.events[0]?.type).toBe("unit_started")
      expect(h.errors).toEqual([])
      expect(errorSpy.mock.calls).toEqual([])
      expect(warnSpy.mock.calls).toEqual([])
    })
  }

  it("uses all 28 block types between the golden units", () => {
    const types = new Set<string>()
    for (const g of GOLDEN_UNITS) for (const loc of walkBlocks(g.unit)) types.add(loc.block.type)
    expect(types.size).toBe(28)
  })
})

describe("defensive rendering", () => {
  const withBlocks = (blocks: unknown[], extra: Partial<LufUnit> = {}): LufUnit =>
    ({
      ...elasticityUnit,
      ...extra,
      steps: [
        { id: "s1", kind: "explore", title: "One", blocks },
        { id: "s2", kind: "check", title: "Two", blocks: elasticityUnit.steps[1]!.blocks },
      ],
    }) as LufUnit

  it("an unknown block type renders nothing and is reported", async () => {
    const unit = withBlocks([
      { id: "t1", type: "text", md: "Visible." },
      { id: "x1", type: "hologram", md: "Nope" },
    ])
    const h = renderPlayer(unit)
    await flush()
    expect(visibleText(h.container)).toContain("Visible.")
    expect(visibleText(h.container)).not.toContain("Nope")
    expect(h.container.querySelector('[data-block="x1"]')).toBeNull()
    expect(h.errors).toEqual([{ code: "unknown_block_type", blockId: "x1", message: 'Unknown block type "hologram"' }])
    // The unit stays playable.
    expect(primaryLabel(h.container)).toBe("Next")
  })

  it("a failing expression keeps the static parts and is reported once", async () => {
    const unit = withBlocks([
      { id: "t1", type: "text", md: "Static text stays." },
      { id: "m1", type: "meter", label: "Broken", expr: "1 / 0", max: 10 },
      { id: "v1", type: "value", label: "Also broken", expr: "nope + 1" },
      { id: "s1", type: "state_text", cases: [{ when: "nope > 1", md: "never" }, { when: "true", md: "Fallback case." }] },
    ])
    const h = renderPlayer(unit)
    await flush()
    expect(visibleText(h.container)).toContain("Static text stays.")
    const meter = byRole(h.container, "progressbar", "Broken")
    expect(meter.getAttribute("aria-valuenow")).toBe("0")
    expect(visibleText(h.container)).toContain("Broken")
    expect(visibleText(h.container)).toContain("Fallback case.")
    expect(h.errors.map((e) => e.code)).toEqual(["expression_error", "expression_error", "expression_error"])
    expect(h.errors.map((e) => e.blockId).sort()).toEqual(["m1", "s1", "v1"])
    expect(errorSpy).not.toHaveBeenCalled()
  })

  it("a missing figure shows a placeholder with the alternative text and is reported", async () => {
    const unit = withBlocks([{ id: "f1", type: "figure", figure_id: "fig_9", alt: "A bar chart of prices", caption: "Prices by year" }])
    const h = renderPlayer(unit)
    await flush()
    const img = byRole(h.container, "img", "A bar chart of prices")
    expect(visibleText(img)).toContain("Figure not available")
    expect(visibleText(h.container)).toContain("Prices by year")
    expect(h.errors).toEqual([{ code: "missing_figure", blockId: "f1", message: 'Figure "fig_9" is not available' }])
  })

  it("renders a supplied figure instead of the placeholder", () => {
    const unit = withBlocks([{ id: "f1", type: "figure", figure_id: "fig_1", alt: "A bar chart" }])
    // eslint-disable-next-line @next/next/no-img-element
    const h = renderPlayer(unit, { renderFigure: (id, alt) => <img src={`/api/figures/${id}`} alt={alt} /> })
    expect(h.container.querySelector("img")?.getAttribute("alt")).toBe("A bar chart")
    expect(h.container.querySelector(".luf-figure__placeholder")).toBeNull()
    expect(h.errors).toEqual([])
  })

  it("a block that throws while rendering is dropped and reported, the rest still renders", async () => {
    const unit = withBlocks([
      { id: "t1", type: "text", md: "Still here." },
      // table with a row that is shorter than the columns array does not throw, so break a block hard:
      { id: "c1", type: "choice", prompt: "Broken", options: null, correct: ["a"] },
    ])
    const h = renderPlayer(unit)
    await flush()
    expect(visibleText(h.container)).toContain("Still here.")
    expect(h.errors.some((e) => e.code === "render_error" && e.blockId === "c1")).toBe(true)
  })

  it("treats the unit as untrusted data: raw HTML and external links never reach the DOM as markup", () => {
    const unit = withBlocks([
      {
        id: "t1",
        type: "text",
        md: 'Hello <img src=x onerror="alert(1)"> <script>alert(2)</script> **bold** [evil](https://evil.example/x) [ok](source:ch_118) ![pic](https://evil.example/p.png)',
      },
    ])
    const h = renderPlayer(unit, { resolveSource: (s) => (s.chunk_id === "ch_118" ? "/materials/m_01?chunk=ch_118" : "https://evil.example") })
    const stage = blockEl(h.container, "t1")
    expect(stage.querySelector("img")).toBeNull()
    expect(stage.querySelector("script")).toBeNull()
    expect(stage.querySelector("strong")?.textContent).toBe("bold")
    const links = [...stage.querySelectorAll("a")]
    expect(links.map((a) => a.getAttribute("href"))).toEqual(["/materials/m_01?chunk=ch_118"])
    expect(stage.textContent).toContain("evil")
  })

  it("only in-app paths become links; other targets from resolveSource are dropped", () => {
    const h = renderPlayer(elasticityUnit, { resolveSource: () => "https://evil.example/x" })
    expect(h.container.querySelector("a")).toBeNull()
    expect(visibleText(h.container)).toContain("slides 10–14")
    const h2 = renderPlayer(elasticityUnit, { resolveSource: () => "/materials/m_01" })
    expect(h2.container.querySelector("a")?.getAttribute("href")).toBe("/materials/m_01")
  })
})

describe("player behaviour", () => {
  it("does not emit events twice in StrictMode and forwards them in order", async () => {
    const h = renderPlayer(elasticityUnit)
    click(primary(h.container))
    click(allByRole(byRole(h.container, "radiogroup"), "radio")[1]!)
    click(primary(h.container))
    click(primary(h.container))
    expect(h.events.map((e) => e.type)).toEqual(["unit_started", "block_answered", "unit_finished"])
  })

  it("shows the follow-up action slot when finished", () => {
    const h = renderPlayer(elasticityUnit, { finishedAction: <button type="button">Back to the plan</button> })
    click(primary(h.container))
    click(allByRole(byRole(h.container, "radiogroup"), "radio")[1]!)
    click(primary(h.container))
    click(primary(h.container))
    expect(visibleText(h.container)).toContain("Unit finished")
    expect(byRole(h.container, "button", "Back to the plan")).toBeTruthy()
    expect(allByRole(h.container, "button", /^(Check|Next|Finish)$/)).toHaveLength(0)
  })
})

