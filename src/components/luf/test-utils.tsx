/**
 * Test helpers for the unit renderer: a tiny DOM driver (no testing-library in this repo), an accessible
 * name computation, and "solvers" that drive the real UI to the correct answer of each block type.
 * Imported by tests only.
 */
import * as React from "react"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { NextIntlClientProvider } from "next-intl"
import { numericExpected, resolveVariables, type LufBlock, type LufEvent, type LufUnit, type OpenBlock } from "@/lib/luf"
import en from "../../../messages/en.json"
import { gapOrder } from "./solution"
import { selectableUnits } from "./blocks/highlight"
import { UnitPlayer } from "./unit-player"
import type { GradeResult, LufRenderError, UnitPlayerProps } from "./types"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

// ---------------------------------------------------------------- rendering

export interface Harness {
  container: HTMLElement
  events: LufEvent[]
  errors: LufRenderError[]
  rerender: (props?: Partial<UnitPlayerProps>) => void
  unmount: () => void
}

const mounted: Harness[] = []

export function cleanupAll() {
  for (const h of mounted.splice(0)) h.unmount()
  document.body.innerHTML = ""
}

export function renderPlayer(unit: LufUnit, props: Partial<UnitPlayerProps> = {}): Harness {
  const events: LufEvent[] = []
  const errors: LufRenderError[] = []
  const container = document.createElement("div")
  document.body.appendChild(container)
  const root: Root = createRoot(container)
  const ui = (extra: Partial<UnitPlayerProps>) => (
    <React.StrictMode>
      <NextIntlClientProvider
        locale="en"
        messages={{ luf: en.luf }}
        timeZone="UTC"
        onError={(e) => {
          throw e
        }}
      >
        <UnitPlayer
          unit={unit}
          locale="en"
          onEvent={(e) => events.push(e)}
          onError={(e) => errors.push(e)}
          {...props}
          {...extra}
        />
      </NextIntlClientProvider>
    </React.StrictMode>
  )
  act(() => root.render(ui({})))
  const h: Harness = {
    container,
    events,
    errors,
    rerender: (extra = {}) => act(() => root.render(ui(extra))),
    unmount: () => {
      act(() => root.unmount())
      container.remove()
    },
  }
  mounted.push(h)
  return h
}

/** Let promises and timers settle inside act. */
export async function flush(ms = 0) {
  await act(async () => {
    await new Promise((r) => setTimeout(r, ms))
  })
}

// ---------------------------------------------------------------- queries

const rawText = (node: Node | null): string => {
  if (!node) return ""
  if (node.nodeType === Node.TEXT_NODE) return node.textContent ?? ""
  if (!(node instanceof Element)) return ""
  if (node.getAttribute("aria-hidden") === "true" || node.hasAttribute("hidden")) return ""
  return [...node.childNodes].map(rawText).join("")
}
const textOf = (node: Node | null): string => rawText(node).replace(/\s+/g, " ").trim()
export { textOf as visibleText }

export function accessibleName(el: Element): string {
  const doc = el.ownerDocument
  const by = el.getAttribute("aria-labelledby")
  if (by) {
    return by
      .split(/\s+/)
      .map((id) => textOf(doc.getElementById(id)))
      .join(" ")
      .trim()
  }
  const aria = el.getAttribute("aria-label")
  if (aria) return aria.trim()
  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) {
    if (el.id) {
      const lab = doc.querySelector(`label[for="${el.id}"]`)
      if (lab) return textOf(lab)
    }
    const wrap = el.closest("label")
    if (wrap) return textOf(wrap)
    return ""
  }
  if (el.tagName === "FIELDSET") return textOf(el.querySelector(":scope > legend"))
  return textOf(el)
}

const SELECTORS: Record<string, string> = {
  button: "button, [role=button]",
  radio: "[role=radio], input[type=radio]",
  checkbox: "[role=checkbox], input[type=checkbox]",
  textbox: "input:not([type]), input[type=text], input[type=search], input[type=number], textarea",
  slider: "input[type=range], [role=slider]",
  progressbar: "[role=progressbar]",
  img: "[role=img], img",
  group: "fieldset, [role=group]",
  radiogroup: "[role=radiogroup]",
  status: "[role=status]",
  combobox: "select",
  region: "[role=region], section[aria-label]",
}

const hiddenAncestor = (el: Element): boolean => !!el.closest("[hidden], [aria-hidden=true]")

export function allByRole(root: ParentNode, role: string, name?: string | RegExp): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>(SELECTORS[role] ?? `[role=${role}]`)].filter((el) => {
    const explicit = el.getAttribute("role")
    if (explicit && explicit !== role) return false
    if (hiddenAncestor(el)) return false
    if (name === undefined) return true
    const n = accessibleName(el)
    return typeof name === "string" ? n === name : name.test(n)
  })
}

export function byRole(root: ParentNode, role: string, name?: string | RegExp): HTMLElement {
  const found = allByRole(root, role, name)
  if (found.length !== 1) {
    throw new Error(`Expected one ${role}${name ? ` named ${String(name)}` : ""}, found ${found.length}: ${found.map(accessibleName).join(" | ")}`)
  }
  return found[0] as HTMLElement
}

export const queryByRole = (root: ParentNode, role: string, name?: string | RegExp) => allByRole(root, role, name)[0] ?? null

export function blockEl(root: ParentNode, id: string): HTMLElement {
  const el = root.querySelector<HTMLElement>(`[data-block="${id}"]`)
  if (!el) throw new Error(`No element for block ${id}`)
  return el
}

// ---------------------------------------------------------------- actions

export function click(el: Element) {
  act(() => {
    ;(el as HTMLElement).click()
  })
}

export function setValue(el: Element, value: string) {
  act(() => {
    const proto =
      el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype
    const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set as (v: string) => void
    setter.call(el, value)
    el.dispatchEvent(new Event(el instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }))
  })
}

export function press(el: Element, key: string, init: KeyboardEventInit = {}) {
  act(() => {
    el.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init }))
  })
}

/** The primary button of the unit frame (the action slot). */
export function primary(root: ParentNode): HTMLButtonElement {
  const b = allByRole(root, "button", /^(Check|Next|Finish)$/)
  if (b.length !== 1) throw new Error(`Expected one primary button, found ${b.length}`)
  return b[0] as HTMLButtonElement
}

export const primaryLabel = (root: ParentNode) => accessibleName(primary(root))

// ---------------------------------------------------------------- solvers

type Solvable = LufBlock

const norm = (s: string | null | undefined) => (s ?? "").replace(/\s+/g, " ").trim()

function clickByText(root: ParentNode, selector: string, text: string) {
  const el = [...root.querySelectorAll<HTMLElement>(selector)].find((e) => textOf(e) === text || textOf(e).startsWith(`${text} `) || textOf(e).startsWith(`${text},`))
  if (!el) throw new Error(`No ${selector} with text "${text}"`)
  click(el)
}

function fieldByLabel(root: ParentNode, label: string): HTMLElement {
  const lab = [...root.querySelectorAll("label")].find((l) => norm(l.textContent) === label)
  const doc = (root as Element).ownerDocument ?? (root as Document)
  const found = lab ? doc.getElementById((lab as HTMLLabelElement).htmlFor) : null
  const r = found ?? root.querySelector<HTMLElement>(`[aria-label="${label}"]`)
  if (!r) throw new Error(`No field labelled "${label}"`)
  return r
}

/** Drive the UI of one block (or of a stepper input, `el` is then its container) to the correct answer. */
export function solveBlock(el: HTMLElement, block: Solvable, unit: LufUnit, wrong = false): void {
  const b = block as LufBlock
  const text = (list: readonly { id: string; text: string }[], id: string) => list.find((x) => x.id === id)?.text as string
  switch (b.type) {
    case "choice": {
      const ids = wrong ? b.options.filter((o) => !b.correct.includes(o.id)).slice(0, 1).map((o) => o.id) : b.correct
      for (const id of ids) click(el.querySelector(`[data-option="${id}"]`) as Element)
      return
    }
    case "true_false": {
      const rows = [...el.querySelectorAll(".luf-tf__row")]
      b.statements.forEach((s, i) => {
        const chips = rows[i]?.querySelectorAll("button") as NodeListOf<HTMLButtonElement>
        const value = wrong ? !s.correct : s.correct
        click(chips[value ? 0 : 1] as Element)
      })
      return
    }
    case "cloze": {
      gapOrder(b.template, b.gaps).forEach((id, i) => {
        const gap = b.gaps[id]!
        const word = wrong ? "zzz" : gap.accept[0]!
        const ctl = el.querySelector<HTMLElement>(`[aria-label^="Gap ${i + 1} of"]`) as HTMLElement
        if (gap.options) {
          click(ctl)
          const pick = wrong ? (gap.options.find((o) => !gap.accept.includes(o)) ?? gap.options[0]!) : word
          clickByText(el.querySelector(`[aria-label="Options for gap ${i + 1}"]`)!, "button", pick)
        } else setValue(ctl, word)
      })
      return
    }
    case "numeric": {
      const vars = resolveVariables(unit.variables, {}).values
      const expected = numericExpected(b, { vars })
      setValue(el.querySelector("input") as Element, String(wrong ? expected + 1000 : expected))
      return
    }
    case "order":
    case "timeline": {
      const items = b.type === "order" ? b.items : b.events
      b.correct_order.forEach((id, i) => {
        const target = text(items, id)
        for (;;) {
          const texts = [...el.querySelectorAll(".luf-sortable__item .luf-sortable__text")].map((x) => norm(x.textContent))
          const j = texts.indexOf(target)
          if (j <= i) break
          click(byRole(el, "button", `Move ${target} ${b.type === "order" ? "up" : "earlier"}`))
        }
      })
      if (wrong) {
        const first = text(items, b.correct_order[0] as string)
        click(byRole(el, "button", `Move ${first} ${b.type === "order" ? "down" : "later"}`))
      }
      return
    }
    case "match": {
      for (const p of b.pairs) {
        const left = text(b.left, p.left)
        const right = text(b.right, wrong ? (b.pairs[(b.pairs.indexOf(p) + 1) % b.pairs.length]?.right as string) : p.right)
        const cols = el.querySelectorAll(".luf-match__col")
        clickByText(cols[0]!, "button.bp-chip", left)
        clickByText(cols[1]!, "button.bp-chip", right)
      }
      return
    }
    case "categorize": {
      for (const item of b.items) {
        const bucket = wrong ? (b.buckets.find((x) => x.id !== item.bucket) as { id: string; text: string }) : (b.buckets.find((x) => x.id === item.bucket) as { id: string; text: string })
        clickByText(el.querySelector(".luf-cat__pool")!, "button", item.text)
        const tile = [...el.querySelectorAll<HTMLElement>(".luf-cat__bucket")].find((t) => t.getAttribute("aria-label") === bucket.text) as HTMLElement
        click([...tile.querySelectorAll("button")].find((x) => textOf(x).startsWith("Place here")) as Element)
      }
      return
    }
    case "label": {
      b.regions.forEach((r, i) => {
        const field = fieldByLabel(el, `Marker ${i + 1}`)
        setValue(field, wrong ? (r.options?.find((o) => !r.accept.includes(o)) ?? "zzz") : (r.accept[0] as string))
      })
      return
    }
    case "table_fill": {
      for (const blank of b.blanks) {
        const label = `${b.columns[blank.col] ?? ""}, ${b.rows[blank.row]?.[0] || String(blank.row + 1)}`
        const field = el.querySelector(`[aria-label="${label}"]`) as HTMLElement
        setValue(field, wrong ? (blank.options?.find((o) => !blank.accept.includes(o)) ?? "zzz") : (blank.accept[0] as string))
      }
      return
    }
    case "highlight": {
      const source = b.code ?? b.text ?? ""
      const units = selectableUnits(source, b.code !== undefined)
      const buttons = [...el.querySelectorAll<HTMLElement>(".luf-word, .luf-line")]
      const targets = wrong ? [{ start: 0, end: 1 }] : b.targets
      for (const t of targets) {
        units.forEach((u, i) => {
          if (Math.min(u.end, t.end) > Math.max(u.start, t.start)) click(buttons[i] as Element)
        })
      }
      return
    }
    case "stepper": {
      const containers = [...el.querySelectorAll<HTMLElement>(".luf-stepper__input")]
      let k = 0
      for (const s of b.steps) {
        if (!("input" in s)) continue
        solveBlock(containers[k++] as HTMLElement, s.input as unknown as LufBlock, unit, wrong)
      }
      return
    }
    case "short_answer":
    case "long_answer":
    case "code_answer":
    case "self_explain": {
      setValue(el.querySelector("textarea") as Element, wrong ? "I do not know." : "A decent answer that mentions the key points.")
      return
    }
    default:
      return
  }
}

/** A grading result that gives full marks, built from the rubric. */
export function fullMarks(block: OpenBlock, extra: Partial<GradeResult> = {}): GradeResult {
  const total = block.rubric.reduce((s, c) => s + c.points, 0)
  return {
    block_id: block.id,
    score: total,
    max_score: total,
    criteria: block.rubric.map((c) => ({ id: c.id, status: "met" as const, points: c.points, evidence: "A decent answer" })),
    feedback: { right: "You named the main point.", missing: null, wrong: null },
    sources: [{ chunk_id: "ch_1", material_id: "m_1", locator: "slide 3" }],
    confidence: 0.9,
    ...extra,
  }
}

/** Ids of the blocks of the current step that are in the DOM and are inputs of the unit definition. */
export function topLevelBlocks(unit: LufUnit): LufBlock[] {
  return unit.steps.flatMap((s) => s.blocks)
}

/**
 * Play a unit to its end through the UI, answering every block correctly. Returns the number of steps seen.
 */
export async function playUnit(h: Harness, unit: LufUnit, opts: { wrong?: boolean } = {}): Promise<number> {
  const solved = new Set<string>()
  const all = topLevelBlocks(unit)
  let steps = 0
  let guard = 0
  for (;;) {
    if (guard++ > 60) throw new Error("The unit did not finish")
    if (h.container.querySelector(".luf-title")?.textContent === "Unit finished") return steps
    if (!solved.has(`step:${h.container.querySelector(".luf-title")?.textContent}`)) {
      steps += 1
      solved.add(`step:${h.container.querySelector(".luf-title")?.textContent}`)
    }
    for (const b of all) {
      if (solved.has(b.id)) continue
      const el = h.container.querySelector<HTMLElement>(`[data-block="${b.id}"]`)
      if (!el) continue
      solved.add(b.id)
      solveBlock(el, b, unit, opts.wrong)
    }
    const p = primary(h.container)
    if (p.disabled) throw new Error(`Primary button "${accessibleName(p)}" is disabled. Page: ${textOf(h.container)}`)
    click(p)
    await flush()
  }
}
