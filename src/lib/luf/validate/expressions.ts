import { walkBlocks } from "../blocks"
import {
  ExprError,
  evaluate,
  parseExpression,
  staticCheck,
  type BlockStateReader,
  type Expr,
  type Value,
} from "../expr"
import type { LufUnit } from "../types"
import { resolveVariables } from "../variables"
import { issue, type ValidateOptions, type ValidationIssue } from "./issues"
import { collectExprSites, type ExprSite } from "./sites"

const C = "expressions" as const
const MAX_COMBOS = 500
const MAX_CORNERS = 64
const PLOT_POINTS = 21

type SliderBlock = Extract<ReturnType<typeof walkBlocks>[number]["block"], { type: "slider" }>

/** Sample values of one slider: min, max and every step, thinned to `max` points. */
export function sliderSamples(b: Pick<SliderBlock, "min" | "max" | "step">, max = 25): number[] {
  if (!(b.max > b.min) || !(b.step > 0)) return [b.min]
  const n = Math.floor((b.max - b.min) / b.step + 1e-9) + 1
  const all: number[] = []
  for (let i = 0; i < n; i++) all.push(round(b.min + i * b.step))
  if (all[all.length - 1] !== b.max) all.push(b.max)
  if (all.length <= max) return all
  const out: number[] = []
  for (let i = 0; i < max; i++) out.push(all[Math.round((i * (all.length - 1)) / (max - 1))] as number)
  return [...new Set(out)]
}
const round = (x: number) => Math.round(x * 1e9) / 1e9

/** Slider value combinations to evaluate: the full product when small, else sweeps plus corners. */
export function sliderCombos(unit: LufUnit, maxSamples = 25): Record<string, Value>[] {
  const sliders: { bind: string; samples: number[]; initial: Value | undefined }[] = []
  const seen = new Set<string>()
  for (const { block: b } of walkBlocks(unit)) {
    if (b.type !== "slider" || seen.has(b.bind)) continue
    seen.add(b.bind)
    const initial = unit.variables?.find((v) => v.name === b.bind)?.initial as Value | undefined
    sliders.push({ bind: b.bind, samples: sliderSamples(b, maxSamples), initial })
  }
  if (!sliders.length) return [{}]
  const total = sliders.reduce((p, s) => p * s.samples.length, 1)
  if (total <= MAX_COMBOS) {
    let combos: Record<string, Value>[] = [{}]
    for (const s of sliders) combos = combos.flatMap((c) => s.samples.map((v) => ({ ...c, [s.bind]: v })))
    return combos
  }
  const base: Record<string, Value> = {}
  for (const s of sliders) if (s.initial !== undefined) base[s.bind] = s.initial
  const combos: Record<string, Value>[] = [{ ...base }]
  for (const s of sliders) for (const v of s.samples) combos.push({ ...base, [s.bind]: v })
  const corners = Math.min(MAX_CORNERS, 2 ** Math.min(sliders.length, 6))
  for (let mask = 0; mask < corners; mask++) {
    const c: Record<string, Value> = { ...base }
    sliders.forEach((s, i) => {
      c[s.bind] = (mask >> i) & 1 ? (s.samples[s.samples.length - 1] as number) : (s.samples[0] as number)
    })
    combos.push(c)
  }
  return combos
}

/** Block state used when validating: nothing answered. Numeric answers read as 0, others as "". */
export function stubReader(unit: LufUnit): BlockStateReader {
  const types = new Map(walkBlocks(unit).map((l) => [l.block.id, l.block.type]))
  return {
    answer: (id) => (types.get(id) === "numeric" || types.get(id) === "slider" ? 0 : ""),
    correct: () => false,
    attempts: () => 0,
  }
}

function describeCombo(c: Record<string, Value>): string {
  const e = Object.entries(c)
  return e.length ? ` (when ${e.map(([k, v]) => `${k} = ${v}`).join(", ")})` : ""
}

/** Check 3: parse and evaluate every expression over the slider ranges. */
export function checkExpressions(unit: LufUnit, opts: ValidateOptions = {}): ValidationIssue[] {
  const out: ValidationIssue[] = []
  const reported = new Set<string>()
  const add = (path: string, code: string, message: string) => {
    // Unknown names and dependency cycles are reported by the references check.
    if (code === "unknown_identifier" || code === "dependency_failed") return
    const key = `${path}|${code}`
    if (reported.has(key)) return
    reported.add(key)
    out.push(issue(C, path, code, message))
  }

  // slider sanity and plot ranges
  for (const { block: b, path } of walkBlocks(unit)) {
    if (b.type === "slider") {
      if (!(b.max > b.min)) add(path, "slider_range_invalid", `Slider "${b.id}" needs min < max`)
      const v = unit.variables?.find((x) => x.name === b.bind)
      if (v && v.initial !== undefined) {
        if (typeof v.initial !== "number") add(`${path}.bind`, "bind_not_number", `Variable "${b.bind}" is bound to a slider and must be a number`)
        else if (v.initial < b.min || v.initial > b.max) add(`${path}.bind`, "bind_initial_out_of_range", `Initial value ${v.initial} of "${b.bind}" is outside the slider range ${b.min} to ${b.max}`)
      }
    }
    if (b.type === "plot" && !(b.x.max > b.x.min)) add(`${path}.x`, "plot_range_invalid", `Plot "${b.id}" needs x.min < x.max`)
  }

  // parse
  const parsed: { site: ExprSite; ast: Expr }[] = []
  for (const site of collectExprSites(unit)) {
    if (site.role === "answer_expr") continue // answer keys check
    try {
      const ast = parseExpression(site.source)
      for (const e of staticCheck(ast)) add(site.path, e.code, e.message)
      parsed.push({ site, ast })
    } catch (e) {
      const err = e as ExprError
      add(site.path, err.code ?? "parse_error", err.message)
    }
  }

  // evaluate over slider ranges
  const blocks = stubReader(unit)
  const blockById = new Map(walkBlocks(unit).map((l) => [l.block.id, l.block]))
  for (const combo of sliderCombos(unit, opts.maxSamplesPerSlider ?? 25)) {
    const { values, errors } = resolveVariables(unit.variables, combo, blocks)
    const where = describeCombo(combo)
    for (const [name, err] of Object.entries(errors)) {
      const idx = unit.variables?.findIndex((v) => v.name === name) ?? -1
      const path = idx >= 0 ? `variables[${idx}].expr` : "variables"
      add(path, errCode(err), `${err.message}${where}`)
    }
    unit.variables?.forEach((v, i) => {
      const val = values[v.name]
      if (v.expr !== undefined && val !== undefined && typeof val !== v.type) add(`variables[${i}].expr`, "variable_type_mismatch", `"${v.name}" is declared ${v.type} but evaluates to ${typeof val}${where}`)
    })
    const scope = new Map<string, Value>(Object.entries(values))
    for (const { site, ast } of parsed) {
      if (site.role === "variable") continue
      const b = site.blockId ? blockById.get(site.blockId) : undefined
      try {
        if (site.role === "plot_series" || site.role === "plot_marker") {
          if (b?.type !== "plot" || !(b.x.max > b.x.min)) continue
          for (let k = 0; k < PLOT_POINTS; k++) {
            const x = b.x.min + ((b.x.max - b.x.min) * k) / (PLOT_POINTS - 1)
            const sc = new Map(scope).set(b.x.var, x)
            const v = evaluate(ast, { vars: sc, blocks })
            if (typeof v !== "number") throw new ExprError("type_error", "plot expressions must evaluate to numbers")
          }
          continue
        }
        const v = evaluate(ast, { vars: scope, blocks })
        if (site.role === "meter") {
          if (typeof v !== "number") add(site.path, "expr_not_number", `A meter needs a number, got ${typeof v}${where}`)
          else if (b?.type === "meter" && v > b.max) add(site.path, "meter_over_max", `Meter value ${v} is above its max ${b.max}${where}`)
        } else if (site.role === "state_when" || site.role === "show_if") {
          if (typeof v !== "boolean") add(site.path, "expr_not_boolean", `A condition must be true or false, got ${typeof v}${where}`)
        }
      } catch (e) {
        // show_if and state conditions are probed with an empty answer state: a type mismatch there is not a defect.
        if (e instanceof ExprError && e.code === "type_error" && (site.role === "show_if" || site.role === "state_when")) continue
        add(site.path, errCode(e), `${(e as Error).message}${where}`)
      }
    }
  }
  return out
}

function errCode(e: unknown): string {
  return e instanceof ExprError ? e.code : "expr_eval_error"
}
