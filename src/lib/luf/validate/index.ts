import type { LufUnit } from "../types"
import { checkAnswerKeys } from "./answer-keys"
import { checkExpressions } from "./expressions"
import { CHECK_ORDER, type CheckName, type ValidateOptions, type ValidationIssue, type ValidationResult } from "./issues"
import { checkLanguageAndLength } from "./language"
import { checkPatternRules } from "./pattern"
import { checkReferences } from "./references"
import { checkSchema } from "./schema-check"

export * from "./issues"
export { checkSchema } from "./schema-check"
export { checkReferences } from "./references"
export { checkExpressions, sliderCombos, sliderSamples, stubReader } from "./expressions"
export { checkAnswerKeys } from "./answer-keys"
export { checkLanguageAndLength, languageScores, DETECTABLE_LANGUAGES, unitProse } from "./language"
export { checkPatternRules } from "./pattern"
export { collectExprSites, type ExprSite, type ExprRole } from "./sites"

/**
 * A model-based check (blind solve, grounding). Implemented by a later package; it receives a unit that already
 * passed every code check and returns issues with `check` set to its own name.
 */
export type ModelCheck = (unit: LufUnit) => ValidationIssue[] | Promise<ValidationIssue[]>
export interface ModelChecks {
  solvability?: ModelCheck
  grounding?: ModelCheck
}

function sortByCheck(issues: ValidationIssue[]): ValidationIssue[] {
  const rank = new Map<CheckName, number>(CHECK_ORDER.map((c, i) => [c, i]))
  return issues
    .map((x, i) => ({ x, i }))
    .sort((a, b) => (rank.get(a.x.check) as number) - (rank.get(b.x.check) as number) || a.i - b.i)
    .map((e) => e.x)
}

/**
 * Run every code check of table 7.2 in order and return all issues. Never throws.
 * When the schema check fails nothing else runs (the document cannot be traversed safely).
 * Solvability and grounding are not run here; see `validateUnitFull`.
 */
export function validateUnit(input: unknown, opts: ValidateOptions = {}): ValidationResult & { unit?: LufUnit } {
  const { issues: schemaIssues, unit } = checkSchema(input)
  if (!unit) return { ok: false, issues: schemaIssues }
  const issues = sortByCheck([
    ...checkReferences(unit, opts),
    ...checkExpressions(unit, opts),
    ...checkAnswerKeys(unit, opts),
    ...checkLanguageAndLength(unit, opts),
    ...checkPatternRules(unit),
  ])
  return { ok: issues.length === 0, issues, unit }
}

/**
 * `validateUnit` plus the model-based checks, in table order. The model checks run only when the first four
 * checks (schema, references, expressions, answer keys) found nothing, since a blind solve of a broken unit is waste.
 */
export async function validateUnitFull(
  input: unknown,
  opts: ValidateOptions = {},
  models: ModelChecks = {},
): Promise<ValidationResult & { unit?: LufUnit }> {
  const r = validateUnit(input, opts)
  if (!r.unit) return r
  const early = r.issues.some((i) => i.check === "schema" || i.check === "references" || i.check === "expressions" || i.check === "answer_keys")
  if (early) return r
  const extra: ValidationIssue[] = []
  if (models.solvability) extra.push(...(await models.solvability(r.unit)))
  if (models.grounding) extra.push(...(await models.grounding(r.unit)))
  const issues = sortByCheck([...r.issues, ...extra])
  return { ok: issues.length === 0, issues, unit: r.unit }
}
