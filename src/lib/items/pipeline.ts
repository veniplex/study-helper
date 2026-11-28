import type { CognitiveLevel, ItemKind, Notation } from "@/lib/model"
import type { GatewayError, LlmUsage } from "@/lib/llm/types"
import { addUsage, EMPTY_USAGE } from "@/lib/llm/types"
import { checkCardRules, checkCardSchema } from "./card-rules"
import type { ItemBlockType } from "./forms"
import { checkQuestion } from "./question-checks"
import {
  STAGE_CHECK,
  type AnyItemPayload,
  type GeneratedCardPayload,
  type GeneratedQuestionPayload,
  type ItemMeta,
  type ItemStage,
  type ItemValidationRecord,
} from "./types"

/**
 * The code part of the validation pipeline (stages 1 to 3, with the one repair
 * round) and the builders of the validation record. Pure: the model-based stages
 * (grounding, blind solve) and the duplicate check live in `validate.ts`, which
 * needs the database.
 *
 *   1. schema        LUF block schema / card schema and limits
 *   2. answer_keys   `checkAnswerKeys` for the block + stand-alone question rules
 *   3. card_rules    atomicity heuristics (length, yes/no, list size)
 *
 * Cards run stages 1 and 3, questions stages 1 and 2.
 */

export type ItemCandidate = {
  /** Unique within a run: a slot key (S3), or `elementId#n` for cards. */
  key: string
  kind: ItemKind
  /** The knowledge elements it tests; the first is the primary one. */
  elementIds: string[]
  level: CognitiveLevel
  /** Card: `{front, back, cardType}`. Question: the finalised LUF block (`explanation` is separate). */
  payload: unknown
  explanation?: string
  sourceChunkIds: string[]
  /** The model cited nothing usable and the element's chunks were used instead. */
  citedFallback?: boolean
  meta?: ItemMeta
  /** Question forms the slot allowed (stage 1 rejects others). */
  allowedForms?: ItemBlockType[]
}

export type CodeStageFailure = { stage: Extract<ItemStage, "schema" | "answer_keys" | "card_rules">; issues: string[] }

export type CodeStageResult =
  | { ok: true; payload: AnyItemPayload; checks: ItemValidationRecord["checks"] }
  | { ok: false; failure: CodeStageFailure; checks: ItemValidationRecord["checks"] }

/** Stages 1 to 3 for one candidate. */
export function runCodeStages(c: ItemCandidate, opts: { notations?: readonly Notation[] } = {}): CodeStageResult {
  const meta = c.meta
  if (c.kind === "card") {
    const s = checkCardSchema(c.payload)
    if (!s.ok) {
      return {
        ok: false,
        failure: { stage: "schema", issues: s.issues.map((i) => i.message) },
        checks: [{ check: STAGE_CHECK.schema, ok: false, errors: s.issues.map((i) => i.message) }],
      }
    }
    const checks: ItemValidationRecord["checks"] = [{ check: STAGE_CHECK.schema, ok: true }]
    const rules = checkCardRules(s.card, opts)
    if (rules.length > 0) {
      const errors = rules.map((r) => r.message)
      return { ok: false, failure: { stage: "card_rules", issues: errors }, checks: [...checks, { check: STAGE_CHECK.card_rules, ok: false, errors }] }
    }
    checks.push({ check: STAGE_CHECK.card_rules, ok: true })
    const payload: GeneratedCardPayload = { ...s.card, ...(meta ? { meta } : {}) }
    return { ok: true, payload, checks }
  }

  const r = checkQuestion(c.payload, { allowedForms: c.allowedForms })
  if (r.stage !== null) {
    const errors = r.issues.map((i) => `${i.path ? `${i.path}: ` : ""}${i.message}`)
    const checks: ItemValidationRecord["checks"] =
      r.stage === "schema"
        ? [{ check: STAGE_CHECK.schema, ok: false, errors }]
        : [{ check: STAGE_CHECK.schema, ok: true }, { check: STAGE_CHECK.answer_keys, ok: false, errors }]
    return { ok: false, failure: { stage: r.stage, issues: errors }, checks }
  }
  const payload: GeneratedQuestionPayload = {
    block: r.block,
    ...(c.explanation ? { explanation: c.explanation } : {}),
    meta: { ...meta, form: r.block.type },
  }
  return { ok: true, payload, checks: [{ check: STAGE_CHECK.schema, ok: true }, { check: STAGE_CHECK.answer_keys, ok: true }] }
}

export type RepairFn = (
  failures: { candidate: ItemCandidate; failure: CodeStageFailure }[]
) => Promise<{ ok: true; candidates: ItemCandidate[]; usage: LlmUsage } | { ok: false; error: GatewayError; usage: LlmUsage }>

export type Screened = {
  /** Passed stages 1 to 3 (possibly after the repair round). */
  passed: { candidate: ItemCandidate; payload: AnyItemPayload; checks: ItemValidationRecord["checks"]; repaired: boolean }[]
  /** Failed even after the repair round: stay drafts with the reason. */
  failed: { candidate: ItemCandidate; failure: CodeStageFailure; checks: ItemValidationRecord["checks"]; repaired: boolean }[]
  /** Repair calls made (0 or 1). */
  repairs: 0 | 1
  usage: LlmUsage
  /** A budget stop during the repair call: the first-round results are still returned. */
  error?: GatewayError
}

/**
 * Stages 1 to 3 for a batch, then ONE repair round for the failures (concept
 * 7.1 step 5): the failures go back to the model together, the corrected
 * candidates (matched by key) run the stages again. A second failure is final.
 * A repair call that fails for another reason than the budget leaves the
 * failures as they are.
 */
export async function screenCandidates(
  candidates: ItemCandidate[],
  opts: { notations?: readonly Notation[]; repair?: RepairFn }
): Promise<Screened> {
  const passed: Screened["passed"] = []
  const failed: Screened["failed"] = []
  let usage = EMPTY_USAGE
  for (const candidate of candidates) {
    const r = runCodeStages(candidate, opts)
    if (r.ok) passed.push({ candidate, payload: r.payload, checks: r.checks, repaired: false })
    else failed.push({ candidate, failure: r.failure, checks: r.checks, repaired: false })
  }
  if (failed.length === 0 || !opts.repair) return { passed, failed, repairs: 0, usage }

  const res = await opts.repair(failed.map((f) => ({ candidate: f.candidate, failure: f.failure })))
  usage = addUsage(usage, res.usage)
  if (!res.ok) {
    return { passed, failed, repairs: 1, usage, ...(res.error.kind === "budget_exceeded" ? { error: res.error } : {}) }
  }
  const byKey = new Map(res.candidates.map((c) => [c.key, c]))
  const stillFailed: Screened["failed"] = []
  for (const f of failed) {
    const fixed = byKey.get(f.candidate.key)
    if (!fixed) {
      stillFailed.push({ ...f, repaired: true })
      continue
    }
    const r = runCodeStages(fixed, opts)
    if (r.ok) passed.push({ candidate: fixed, payload: r.payload, checks: r.checks, repaired: true })
    else stillFailed.push({ candidate: fixed, failure: r.failure, checks: r.checks, repaired: true })
  }
  return { passed, failed: stillFailed, repairs: 1, usage }
}

// ---- Validation records -----------------------------------------------------------------------

export function failedRecord(args: {
  stage: ItemStage
  reason: string
  checks: ItemValidationRecord["checks"]
  repairs: number
  retryable?: boolean
  generatedBy?: string
  now?: Date
  extra?: Partial<ItemValidationRecord>
}): ItemValidationRecord {
  return {
    passed: false,
    checks: args.checks,
    repairs: args.repairs,
    validatedAt: (args.now ?? new Date()).toISOString(),
    failedStage: args.stage,
    reason: args.reason.slice(0, 600),
    ...(args.retryable ? { retryable: true } : {}),
    ...(args.generatedBy ? { generatedBy: args.generatedBy } : {}),
    ...args.extra,
  }
}

export function passedRecord(args: {
  checks: ItemValidationRecord["checks"]
  repairs: number
  unverified?: boolean
  generatedBy?: string
  now?: Date
  extra?: Partial<ItemValidationRecord>
}): ItemValidationRecord {
  return {
    passed: true,
    checks: args.checks,
    repairs: args.repairs,
    validatedAt: (args.now ?? new Date()).toISOString(),
    ...(args.unverified ? { unverified: true } : {}),
    ...(args.generatedBy ? { generatedBy: args.generatedBy } : {}),
    ...args.extra,
  }
}
