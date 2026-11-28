/**
 * Scoring of closed blocks (spec 6.2, normalisation rules 6.5). Pure functions, usable on the client and,
 * with the same code, on the server (7.3: the server result is authoritative).
 *
 * `scoreBlock` never throws on a malformed answer (it scores 0); it throws only when the block itself
 * cannot be scored (`numeric.answer_expr` that does not evaluate).
 */
import { z } from "zod"
import { ExprError, evaluate, parseExpression, type EvalContext } from "./expr"
import { LIMITS } from "./limits"
import type {
  AnswerMap,
  BlockOfType,
  ClosedBlock,
  ClosedBlockType,
  ScorePart,
  ScoreResult,
  StepperInputBlock,
  TextRange,
} from "./types"

export type ScoreContext = EvalContext

/** Remove float noise at the ends: a sum that is within 1e-9 of 0 or of the maximum becomes exactly that. */
const snap = (x: number, max: number): number => (Math.abs(x) < 1e-9 ? 0 : Math.abs(x - max) < 1e-9 ? max : x)

// ---------------------------------------------------------------- answer schemas

const strArray = z.array(z.string())
const strRecord = z.record(z.string(), z.string())

/** Zod schemas of the stored answer shapes. The server uses these to validate a stored answer. */
export const answerSchemas = {
  choice: strArray,
  true_false: z.record(z.string(), z.boolean()),
  cloze: strRecord,
  numeric: z.union([z.string(), z.number()]),
  order: strArray,
  match: strRecord,
  categorize: strRecord,
  label: strRecord,
  table_fill: strRecord,
  highlight: z.array(z.object({ start: z.number(), end: z.number() })),
  timeline: strArray,
  stepper: z.record(z.string(), z.unknown()),
} as const satisfies Record<ClosedBlockType, z.ZodType>

// ---------------------------------------------------------------- normalisation (6.5)

/** Trim, collapse whitespace, NFC; case-insensitive unless `strict`. */
export function normalizeText(s: string, strict = false): string {
  const t = s.normalize("NFC").trim().replace(/\s+/g, " ")
  return strict ? t : t.toLowerCase()
}

export function matchesAccept(input: string, accept: readonly string[], strict = false): boolean {
  const n = normalizeText(input, strict)
  if (n === "") return false
  return accept.some((a) => normalizeText(a, strict) === n)
}

/** Parse "12.5", "12,5", "1.234,5", "1 000", "-3e2", "12 kg". Returns null when there is no number. */
export function parseNumeric(input: string | number): { value: number; unit?: string } | null {
  if (typeof input === "number") return Number.isFinite(input) ? { value: input } : null
  const s = input.trim().replace(/\u2212/g, "-")
  const m = /^([+-]?\d[\d.,\u00A0 ]*?(?:[eE][+-]?\d+)?)\s*([^\d\s.,].*)?$/u.exec(s)
  if (!m) return null
  let num = (m[1] as string).replace(/[\u00A0 ]/g, "")
  const lastDot = num.lastIndexOf(".")
  const lastComma = num.lastIndexOf(",")
  if (lastDot >= 0 && lastComma >= 0) {
    const dec = lastDot > lastComma ? "." : ","
    const thou = dec === "." ? /,/g : /\./g
    num = num.replace(thou, "")
    if (dec === ",") num = num.replace(",", ".")
  } else if (lastComma >= 0) {
    num = (num.match(/,/g) as RegExpMatchArray).length === 1 ? num.replace(",", ".") : num.replace(/,/g, "")
  } else if (lastDot >= 0 && (num.match(/\./g) as RegExpMatchArray).length > 1) {
    num = num.replace(/\./g, "")
  }
  const value = Number(num)
  if (!Number.isFinite(value)) return null
  const unit = m[2]?.trim().replace(/\s+/g, " ")
  return unit ? { value, unit } : { value }
}

// ---------------------------------------------------------------- result building

interface PartIn {
  id: string
  /** Fraction of the part's share, 0..1. */
  frac: number
}

function build(points: number, parts: PartIn[], extra?: ScorePart[], correct?: boolean): ScoreResult {
  const per = points / Math.max(1, parts.length)
  const ps: ScorePart[] = parts.map((p) => ({ id: p.id, score: p.frac * per, maxScore: per, correct: p.frac >= 1 }))
  if (extra) ps.push(...extra)
  const score = snap(ps.reduce((s, p) => s + p.score, 0), points)
  return { score, maxScore: points, correct: correct ?? ps.every((p) => p.correct), parts: ps }
}

const zero = (points: number, id: string): ScoreResult => build(points, [{ id, frac: 0 }])

/** Fields a block needs in order to be scored; `points` is absent on blocks embedded in a stepper. */
type Scorable<T extends ClosedBlockType> = Pick<BlockOfType<T>, "id"> & { points?: number | undefined } & Omit<
    BlockOfType<T>,
    "id" | "type" | "points" | "scored" | "show_if" | "sources" | "feedback" | "prompt" | "knowledge_element_id" | "level" | "max_attempts"
  >

const pointsFor = (b: { points?: number | undefined }): number => b.points ?? LIMITS.defaultPoints

// ---------------------------------------------------------------- per block type

export const isMultipleChoice = (b: { multiple?: boolean | undefined; correct: readonly string[] }): boolean => b.multiple ?? b.correct.length > 1

export function scoreChoice(b: Scorable<"choice">, answer: AnswerMap["choice"]): ScoreResult {
  const points = pointsFor(b)
  const valid = new Set(b.options.map((o) => o.id))
  const sel = new Set(answer.filter((a) => valid.has(a)))
  const key = new Set(b.correct)
  const hits = [...sel].filter((s) => key.has(s)).length
  const wrong = sel.size - hits
  let frac: number
  if (isMultipleChoice(b)) frac = Math.max(0, (hits - wrong) / key.size)
  else frac = sel.size === 1 && hits === 1 ? 1 : 0
  if (hits === key.size && wrong === 0) frac = 1
  return build(points, [{ id: b.id, frac }])
}

export function scoreTrueFalse(b: Scorable<"true_false">, answer: AnswerMap["true_false"]): ScoreResult {
  return build(
    pointsFor(b),
    b.statements.map((s) => ({ id: s.id, frac: has(answer, s.id) && answer[s.id] === s.correct ? 1 : 0 })),
  )
}

export function scoreCloze(b: Scorable<"cloze">, answer: AnswerMap["cloze"]): ScoreResult {
  return build(
    pointsFor(b),
    Object.entries(b.gaps).map(([gid, gap]) => ({
      id: gid,
      frac: has(answer, gid) && matchesAccept(answer[gid] as string, gap.accept, b.strict ?? false) ? 1 : 0,
    })),
  )
}

export function scoreNumeric(b: Scorable<"numeric">, answer: AnswerMap["numeric"], ctx: ScoreContext = {}): ScoreResult {
  const points = pointsFor(b)
  const expected = numericExpected(b, ctx)
  const parsed = parseNumeric(answer)
  if (!parsed) return zero(points, b.id)
  if (parsed.unit !== undefined) {
    const units = [b.unit, ...(b.accept_units ?? [])].filter((u): u is string => u !== undefined).map((u) => normalizeText(u))
    if (!units.includes(normalizeText(parsed.unit))) return zero(points, b.id)
  }
  const tol = b.tolerance ?? 0
  const abs = b.tolerance_type === "percent" ? (Math.abs(expected) * tol) / 100 : tol
  const ok = Math.abs(parsed.value - expected) <= abs + 1e-9 * Math.max(1, Math.abs(expected))
  return build(points, [{ id: b.id, frac: ok ? 1 : 0 }])
}

/** The expected value of a numeric block; evaluates `answer_expr` with the current variables. */
export function numericExpected(b: Pick<BlockOfType<"numeric">, "answer" | "answer_expr">, ctx: ScoreContext = {}): number {
  if (b.answer !== undefined) return b.answer
  if (b.answer_expr === undefined) throw new ExprError("invalid_argument", "numeric block has neither answer nor answer_expr")
  const v = evaluate(parseExpression(b.answer_expr), ctx)
  if (typeof v !== "number") throw new ExprError("type_error", "answer_expr must evaluate to a number")
  return v
}

/** Longest common subsequence of two id lists; returns the ids of `a` that are part of it. */
export function longestCorrectSubsequence(a: readonly string[], b: readonly string[]): Set<string> {
  const n = a.length
  const m = b.length
  const dp: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0))
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i]![j] = a[i] === b[j] ? dp[i + 1]![j + 1]! + 1 : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!)
    }
  }
  const kept = new Set<string>()
  let i = 0
  let j = 0
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      kept.add(a[i] as string)
      i++
      j++
    } else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) i++
    else j++
  }
  return kept
}

function scoreSequence(points: number, ids: readonly string[], correctOrder: readonly string[], answer: readonly string[]): ScoreResult {
  const known = new Set(ids)
  const seen = new Set<string>()
  const cleaned = answer.filter((a) => known.has(a) && !seen.has(a) && seen.add(a))
  const kept = longestCorrectSubsequence(cleaned, correctOrder)
  const exact = kept.size === correctOrder.length && cleaned.length === correctOrder.length
  const r = build(points, correctOrder.map((id) => ({ id, frac: kept.has(id) ? 1 : 0 })))
  // Full credit only if exact: the score is at most the share of kept items, and `correct` needs the exact order.
  return exact ? r : { ...r, correct: false }
}

export function scoreOrder(b: Scorable<"order">, answer: AnswerMap["order"]): ScoreResult {
  return scoreSequence(pointsFor(b), b.items.map((i) => i.id), b.correct_order, answer)
}

export function scoreTimeline(b: Scorable<"timeline">, answer: AnswerMap["timeline"]): ScoreResult {
  return scoreSequence(pointsFor(b), b.events.map((i) => i.id), b.correct_order, answer)
}

export function scoreMatch(b: Scorable<"match">, answer: AnswerMap["match"]): ScoreResult {
  return build(
    pointsFor(b),
    b.pairs.map((p) => ({ id: p.left, frac: has(answer, p.left) && answer[p.left] === p.right ? 1 : 0 })),
  )
}

export function scoreCategorize(b: Scorable<"categorize">, answer: AnswerMap["categorize"]): ScoreResult {
  return build(
    pointsFor(b),
    b.items.map((i) => ({ id: i.id, frac: has(answer, i.id) && answer[i.id] === i.bucket ? 1 : 0 })),
  )
}

export function scoreLabel(b: Scorable<"label">, answer: AnswerMap["label"]): ScoreResult {
  return build(
    pointsFor(b),
    b.regions.map((r) => ({ id: r.id, frac: has(answer, r.id) && matchesAccept(answer[r.id] as string, r.accept, b.strict ?? false) ? 1 : 0 })),
  )
}

export function scoreTableFill(b: Scorable<"table_fill">, answer: AnswerMap["table_fill"]): ScoreResult {
  return build(
    pointsFor(b),
    b.blanks.map((c) => ({ id: c.id, frac: has(answer, c.id) && matchesAccept(answer[c.id] as string, c.accept, b.strict ?? false) ? 1 : 0 })),
  )
}

/** A target counts as found when the selections cover at least this share of it. */
export const HIGHLIGHT_HIT_SHARE = 0.5

function mergeRanges(rs: TextRange[]): TextRange[] {
  const sorted = [...rs].sort((a, b) => a.start - b.start)
  const out: TextRange[] = []
  for (const r of sorted) {
    const last = out[out.length - 1]
    if (last && r.start <= last.end) last.end = Math.max(last.end, r.end)
    else out.push({ ...r })
  }
  return out
}
const overlap = (a: TextRange, b: TextRange): number => Math.max(0, Math.min(a.end, b.end) - Math.max(a.start, b.start))

export function scoreHighlight(b: Scorable<"highlight">, answer: AnswerMap["highlight"]): ScoreResult {
  const points = pointsFor(b)
  const limit = b.max_selections ?? b.targets.length
  const sels = answer
    .filter((r) => Number.isInteger(r.start) && Number.isInteger(r.end) && r.start >= 0 && r.end > r.start)
    .slice(0, limit)
  const merged = mergeRanges(sels)
  const parts: PartIn[] = b.targets.map((t, i) => {
    const covered = merged.reduce((s, m) => s + overlap(m, t), 0)
    return { id: `t${i + 1}`, frac: covered / (t.end - t.start) >= HIGHLIGHT_HIT_SHARE ? 1 : 0 }
  })
  const stray = sels.filter((s) => !b.targets.some((t) => overlap(s, t) > 0)).length
  const per = points / parts.length
  const hits = parts.filter((p) => p.frac === 1).length
  const net = Math.max(0, hits - stray)
  // The "stray" part holds the penalty so that sum(parts.score) === score.
  const penalty = (net - hits) * per
  const extra: ScorePart[] = [{ id: "stray", score: penalty, maxScore: 0, correct: stray === 0 }]
  return build(points, parts, extra, hits === parts.length && stray === 0)
}

export function scoreStepper(b: Scorable<"stepper">, answer: AnswerMap["stepper"], ctx: ScoreContext = {}): ScoreResult {
  const points = pointsFor(b)
  const inputs: StepperInputBlock[] = []
  for (const s of b.steps) if ("input" in s) inputs.push(s.input)
  const parts: PartIn[] = inputs.map((inp) => {
    const a = has(answer, inp.id) ? answer[inp.id] : undefined
    const r = scoreInner(inp, a, ctx)
    return { id: inp.id, frac: r.maxScore === 0 ? 0 : r.score / r.maxScore }
  })
  return build(points, parts.length ? parts : [{ id: b.id, frac: 0 }])
}

function scoreInner(inp: StepperInputBlock, answer: unknown, ctx: ScoreContext): ScoreResult {
  return scoreBlock({ ...inp, points: 1 } as unknown as ClosedBlock, answer, ctx)
}

function has(rec: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(rec, key)
}

// ---------------------------------------------------------------- entry point

/**
 * Score one closed block against a stored answer. Unanswered or malformed answers score 0.
 * `ctx.vars` is needed when `numeric.answer_expr` reads variables.
 */
export function scoreBlock(block: ClosedBlock, answer: unknown, ctx: ScoreContext = {}): ScoreResult {
  const parsed = answerSchemas[block.type].safeParse(answer)
  const points = pointsFor(block)
  if (!parsed.success) {
    if (block.type === "numeric") throw_if_unscorable(block, ctx)
    return zero(points, block.id)
  }
  const a = parsed.data as never
  switch (block.type) {
    case "choice": return scoreChoice(block, a)
    case "true_false": return scoreTrueFalse(block, a)
    case "cloze": return scoreCloze(block, a)
    case "numeric": return scoreNumeric(block, a, ctx)
    case "order": return scoreOrder(block, a)
    case "match": return scoreMatch(block, a)
    case "categorize": return scoreCategorize(block, a)
    case "label": return scoreLabel(block, a)
    case "table_fill": return scoreTableFill(block, a)
    case "highlight": return scoreHighlight(block, a)
    case "timeline": return scoreTimeline(block, a)
    case "stepper": return scoreStepper(block, a, ctx)
  }
}

function throw_if_unscorable(block: BlockOfType<"numeric">, ctx: ScoreContext): void {
  numericExpected(block, ctx)
}

/** Maximum score a closed block can reach. */
export const maxScoreOfClosed = (block: ClosedBlock): number => pointsFor(block)

/**
 * Whether the learner has given a complete answer, i.e. every part answered. The session uses this to
 * enable the "Check" button.
 */
export function isAnswerComplete(block: ClosedBlock | StepperInputBlock, answer: unknown): boolean {
  const parsed = answerSchemas[block.type].safeParse(answer)
  if (!parsed.success) return false
  const a = parsed.data as unknown
  const filled = (rec: unknown, ids: readonly string[]): boolean =>
    ids.every((id) => typeof rec === "object" && rec !== null && has(rec as Record<string, unknown>, id) && String((rec as Record<string, unknown>)[id]).trim() !== "")
  switch (block.type) {
    case "choice": return (a as string[]).length > 0
    case "true_false": return filled(a, block.statements.map((s) => s.id))
    case "cloze": return filled(a, Object.keys(block.gaps))
    case "numeric": return parseNumeric(a as string | number) !== null
    case "order": return (a as string[]).length === block.items.length && new Set(a as string[]).size === block.items.length
    case "timeline": return (a as string[]).length === block.events.length && new Set(a as string[]).size === block.events.length
    case "match": return filled(a, block.pairs.map((p) => p.left))
    case "categorize": return filled(a, block.items.map((i) => i.id))
    case "label": return filled(a, block.regions.map((r) => r.id))
    case "table_fill": return filled(a, block.blanks.map((c) => c.id))
    case "highlight": return (a as TextRange[]).length > 0
    case "stepper":
      return block.steps.every((s) => !("input" in s) || isAnswerComplete(s.input, (a as Record<string, unknown>)[s.input.id]))
  }
}
