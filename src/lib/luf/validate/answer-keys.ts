import { walkBlocks } from "../blocks"
import { evaluate, parseExpression, type Value } from "../expr"
import { normalizeText } from "../scoring"
import type { LufBlock, LufUnit, StepperInputBlock } from "../types"
import { resolveVariables } from "../variables"
import { sliderCombos, stubReader } from "./expressions"
import { issue, type ValidateOptions, type ValidationIssue } from "./issues"

const C = "answer_keys" as const
const GAP_RE = /\{\{([A-Za-z][A-Za-z0-9_-]*)\}\}/g

/** Check 4: the answer key of every closed block is consistent with the block. */
export function checkAnswerKeys(unit: LufUnit, opts: ValidateOptions = {}): ValidationIssue[] {
  const out: ValidationIssue[] = []
  const add = (path: string, code: string, message: string) => out.push(issue(C, path, code, message))
  const blocks = stubReader(unit)
  let combos: Record<string, Value>[] | undefined

  const isPermutation = (list: readonly string[], ids: readonly string[]) =>
    list.length === ids.length && new Set(list).size === list.length && list.every((x) => ids.includes(x))

  const accepts = (path: string, accept: readonly string[], options: readonly string[] | undefined, strict: boolean) => {
    if (accept.every((a) => a.trim() === "")) add(`${path}.accept`, "empty_accept", "accept must contain at least one non-empty answer")
    if (options && !accept.some((a) => options.some((o) => normalizeText(o, strict) === normalizeText(a, strict)))) {
      add(`${path}.accept`, "answer_not_in_options", "none of the accepted answers is among the options the learner can pick")
    }
  }

  const numeric = (path: string, b: Extract<LufBlock, { type: "numeric" }> | Extract<StepperInputBlock, { type: "numeric" }>) => {
    if (b.answer === undefined && b.answer_expr === undefined) add(path, "numeric_no_answer", 'give "answer" or "answer_expr"')
    if (b.answer !== undefined && b.answer_expr !== undefined) add(path, "numeric_two_answers", 'give only one of "answer" and "answer_expr"')
    if (b.answer !== undefined && !Number.isFinite(b.answer)) add(`${path}.answer`, "numeric_not_finite", "answer must be a finite number")
    if (b.tolerance_type === "percent" && b.tolerance !== undefined && b.tolerance > 100) add(`${path}.tolerance`, "tolerance_invalid", "a percent tolerance above 100 accepts almost anything")
    if (b.answer_expr !== undefined) {
      let ast
      try {
        ast = parseExpression(b.answer_expr)
      } catch (e) {
        add(`${path}.answer_expr`, "answer_expr_not_evaluable", (e as Error).message)
        return
      }
      combos ??= sliderCombos(unit, opts.maxSamplesPerSlider ?? 25)
      for (const combo of combos) {
        const { values } = resolveVariables(unit.variables, combo, blocks)
        try {
          const v = evaluate(ast, { vars: values as Record<string, Value>, blocks })
          if (typeof v !== "number") add(`${path}.answer_expr`, "answer_expr_not_evaluable", `answer_expr must be a number, got ${typeof v}`)
        } catch (e) {
          add(`${path}.answer_expr`, "answer_expr_not_evaluable", (e as Error).message)
        }
        if (out.some((i) => i.path === `${path}.answer_expr`)) break
      }
    }
  }

  const cloze = (path: string, b: Extract<LufBlock, { type: "cloze" }> | Extract<StepperInputBlock, { type: "cloze" }>) => {
    const inTemplate = new Set([...b.template.matchAll(GAP_RE)].map((m) => m[1] as string))
    if (inTemplate.size === 0) add(`${path}.template`, "cloze_no_gaps", "template contains no gap such as {{g1}}")
    for (const g of inTemplate) if (!(g in b.gaps)) add(`${path}.gaps`, "cloze_gap_undefined", `template uses {{${g}}} but gaps has no entry for it`)
    for (const [gid, gap] of Object.entries(b.gaps)) {
      if (!inTemplate.has(gid)) add(`${path}.gaps.${gid}`, "cloze_gap_unused", `gaps defines "${gid}" but the template does not use it`)
      accepts(`${path}.gaps.${gid}`, gap.accept, gap.options, "strict" in b ? (b.strict ?? false) : false)
    }
  }

  const choice = (path: string, b: Extract<LufBlock, { type: "choice" }> | Extract<StepperInputBlock, { type: "choice" }>) => {
    const ids = b.options.map((o) => o.id)
    b.correct.forEach((c, i) => {
      if (!ids.includes(c)) add(`${path}.correct[${i}]`, "correct_not_in_options", `correct id "${c}" is not an option`)
    })
    if (new Set(b.correct).size !== b.correct.length) add(`${path}.correct`, "correct_duplicate", "correct lists an option twice")
    if (b.correct.length >= ids.length) add(`${path}.correct`, "all_options_correct", "every option is correct")
    if (b.multiple === false && b.correct.length > 1) add(`${path}.correct`, "single_choice_many_correct", 'multiple is false but more than one option is correct')
  }

  for (const { block: b, path } of walkBlocks(unit)) {
    switch (b.type) {
      case "choice":
        choice(path, b)
        break
      case "true_false":
        break
      case "cloze":
        cloze(path, b)
        break
      case "numeric":
        numeric(path, b)
        break
      case "order":
        if (!isPermutation(b.correct_order, b.items.map((i) => i.id))) add(`${path}.correct_order`, "order_not_permutation", "correct_order must list every item exactly once")
        break
      case "timeline":
        if (!isPermutation(b.correct_order, b.events.map((i) => i.id))) add(`${path}.correct_order`, "order_not_permutation", "correct_order must list every event exactly once")
        for (const k of Object.keys(b.dates ?? {})) {
          if (!b.events.some((e) => e.id === k)) add(`${path}.dates.${k}`, "date_unknown_event", `dates names unknown event "${k}"`)
        }
        break
      case "match": {
        const l = b.left.map((x) => x.id)
        const r = b.right.map((x) => x.id)
        b.pairs.forEach((p, i) => {
          if (!l.includes(p.left)) add(`${path}.pairs[${i}].left`, "pair_unknown_item", `pair uses unknown left id "${p.left}"`)
          if (!r.includes(p.right)) add(`${path}.pairs[${i}].right`, "pair_unknown_item", `pair uses unknown right id "${p.right}"`)
        })
        if (!isPermutation(b.pairs.map((p) => p.left), l)) add(`${path}.pairs`, "pairs_incomplete", "every left item needs exactly one pair")
        if (new Set(b.pairs.map((p) => p.right)).size !== b.pairs.length) add(`${path}.pairs`, "pairs_right_reused", "two pairs use the same right item")
        break
      }
      case "categorize": {
        const ids = b.buckets.map((x) => x.id)
        b.items.forEach((it, i) => {
          if (!ids.includes(it.bucket)) add(`${path}.items[${i}].bucket`, "bucket_unknown", `item "${it.id}" names unknown bucket "${it.bucket}"`)
        })
        for (const bk of b.buckets) {
          if (!b.items.some((it) => it.bucket === bk.id)) add(`${path}.buckets`, "bucket_empty", `bucket "${bk.id}" has no item`)
        }
        break
      }
      case "label":
        b.regions.forEach((r, i) => accepts(`${path}.regions[${i}]`, r.accept, r.options, b.strict ?? false))
        break
      case "table_fill": {
        const cells = new Set<string>()
        b.blanks.forEach((c, i) => {
          const p = `${path}.blanks[${i}]`
          if (c.row >= b.rows.length || c.col >= b.columns.length) add(p, "blank_out_of_range", `blank at row ${c.row}, column ${c.col} is outside the table`)
          else if ((b.rows[c.row]?.[c.col] ?? "") !== "") add(p, "blank_cell_not_empty", "the table cell under a blank must be an empty string")
          if (cells.has(`${c.row}:${c.col}`)) add(p, "blank_duplicate_cell", "two blanks point at the same cell")
          cells.add(`${c.row}:${c.col}`)
          accepts(p, c.accept, c.options, b.strict ?? false)
        })
        break
      }
      case "highlight": {
        const len = (b.text ?? b.code ?? "").length
        b.targets.forEach((t, i) => {
          if (t.end > len) add(`${path}.targets[${i}]`, "target_out_of_range", `target ends at ${t.end} but the text has ${len} characters`)
        })
        const sorted = [...b.targets].sort((x, y) => x.start - y.start)
        for (let i = 1; i < sorted.length; i++) {
          if ((sorted[i] as { start: number }).start < (sorted[i - 1] as { end: number }).end) add(`${path}.targets`, "targets_overlap", "targets must not overlap")
        }
        if (b.max_selections !== undefined && b.max_selections < b.targets.length) add(`${path}.max_selections`, "max_selections_too_low", "max_selections is below the number of targets")
        break
      }
      case "stepper": {
        if (!b.steps.some((s) => "input" in s)) add(`${path}.steps`, "stepper_no_input", "a stepper needs at least one step with an input")
        // The inputs themselves are visited by walkBlocks.
        break
      }
      case "short_answer":
      case "long_answer":
      case "code_answer":
      case "self_explain":
        if (b.rubric.reduce((s, c) => s + c.points, 0) <= 0) add(`${path}.rubric`, "rubric_no_points", "rubric must award points")
        break
      default:
    }
  }
  return out
}
