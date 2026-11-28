import type { CriterionStatus } from "@/lib/model"
import { expectedScore, type GoldenAnswer, type GoldenCase } from "./types"

/**
 * Grading consistency metrics (spec 9.1): per field the share of answers whose
 * score is within one point of the human score, the share of criteria with the
 * human status, and repeat-run stability (the same answer graded `repeats` times
 * gives the same score). Answers that end in a self-grade offer are counted
 * separately: they are not wrong, but they are not an AI score either.
 * Pure: the grading function is injected (a scripted one in tests, the real
 * gateway in `scripts/eval/grading.mjs`).
 */

export type GradeSample = {
  /** Null when the outcome was a self-grade offer. */
  score: number | null
  criteria?: { id: string; status: CriterionStatus }[]
  tokens?: number
}
export type GradeFn = (c: GoldenCase, a: GoldenAnswer) => Promise<GradeSample>

export type FieldEval = {
  field: string
  answers: number
  graded: number
  selfGrade: number
  /** Of the answers that got an AI score. */
  withinOne: number
  criteriaAgree: number
  criteriaTotal: number
  /** Answers whose repeated runs all gave the same score. */
  stable: number
  tokens: number
}
export type GradingEval = {
  fields: FieldEval[]
  repeats: number
  withinOneRate: number
  criteriaAgreementRate: number
  stabilityRate: number
}

export async function evaluateGrading(
  cases: readonly GoldenCase[],
  grade: GradeFn,
  opts: { repeats?: number } = {}
): Promise<GradingEval> {
  const repeats = Math.max(1, opts.repeats ?? 1)
  const fields: FieldEval[] = []
  for (const c of cases) {
    const f: FieldEval = { field: c.field, answers: 0, graded: 0, selfGrade: 0, withinOne: 0, criteriaAgree: 0, criteriaTotal: 0, stable: 0, tokens: 0 }
    for (const a of c.answers) {
      f.answers++
      const runs: GradeSample[] = []
      for (let i = 0; i < repeats; i++) runs.push(await grade(c, a))
      f.tokens += runs.reduce((s, r) => s + (r.tokens ?? 0), 0)
      const first = runs[0]!
      if (runs.every((r) => r.score === first.score)) f.stable++
      if (first.score === null) {
        f.selfGrade++
        continue
      }
      f.graded++
      if (Math.abs(first.score - expectedScore(a)) <= 1 + 1e-9) f.withinOne++
      for (const r of c.rubric) {
        f.criteriaTotal++
        if (first.criteria?.find((x) => x.id === r.id)?.status === a.expected[r.id]!.status) f.criteriaAgree++
      }
    }
    fields.push(f)
  }
  const sum = (k: keyof FieldEval) => fields.reduce((s, f) => s + (f[k] as number), 0)
  const rate = (n: number, d: number) => (d === 0 ? 1 : n / d)
  return {
    fields,
    repeats,
    withinOneRate: rate(sum("withinOne"), sum("graded")),
    criteriaAgreementRate: rate(sum("criteriaAgree"), sum("criteriaTotal")),
    stabilityRate: rate(sum("stable"), sum("answers")),
  }
}

/** The spec's target for phase 6: agreement within one point on at least 85 percent of the test answers. */
export const AGREEMENT_TARGET = 0.85

export function formatGradingEval(e: GradingEval): string {
  const pct = (x: number) => `${(x * 100).toFixed(0)}%`
  const lines = ["field              answers  graded  self-grade  within 1 pt  criteria  stable"]
  for (const f of e.fields) {
    lines.push(
      `${f.field.padEnd(18)} ${String(f.answers).padStart(7)}  ${String(f.graded).padStart(6)}  ${String(f.selfGrade).padStart(10)}  ${pct(f.graded ? f.withinOne / f.graded : 1).padStart(11)}  ${pct(f.criteriaTotal ? f.criteriaAgree / f.criteriaTotal : 1).padStart(8)}  ${pct(f.answers ? f.stable / f.answers : 1).padStart(6)}`
    )
  }
  lines.push(
    `overall: within one point ${pct(e.withinOneRate)} (target ${pct(AGREEMENT_TARGET)}), criteria agreement ${pct(e.criteriaAgreementRate)}, repeat-run stability ${pct(e.stabilityRate)} over ${e.repeats} run(s)`
  )
  return lines.join("\n")
}

