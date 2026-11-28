import type { ChunkLocator, GradingCriterion, GradingResult, SourceCitation } from "@/lib/model"
import { cleanEvidence, evidenceInAnswer } from "./evidence"
import type { GradingChunk, PostProcessed, RawCriterion, RubricCriterionInput } from "./types"

/**
 * Server-side post-processing of an F13 answer (7.3). Everything the model
 * says about points is re-derived here from the rubric, so the score is
 * arithmetic on verified criteria and nothing else:
 *
 * - `met` always earns the criterion's full points; `missing` earns 0.
 * - `partly` earns the model's points clamped below the criterion's maximum and
 *   rounded to halves; a `partly` without any credit is `missing`, one claiming
 *   the full points earns half.
 * - `met` and `partly` need `evidence`: a literal quote of the answer.
 *   Otherwise the criterion is downgraded to `missing` and reported as
 *   fabricated (the caller retries once).
 * - A criterion flagged as contradicting the sources never earns points.
 * - Criteria the model did not mention are `missing`; unknown ids are dropped;
 *   the order is the rubric's.
 */

const half = (x: number) => Math.round(x * 2) / 2

export function postProcessCriteria(
  raw: readonly RawCriterion[],
  rubric: readonly RubricCriterionInput[],
  answer: string,
  opts: { contradicted?: ReadonlySet<string> } = {}
): PostProcessed {
  const byId = new Map<string, RawCriterion>()
  for (const r of raw) if (!byId.has(r.id)) byId.set(r.id, r)
  const fabricated: string[] = []
  const contradicted: string[] = []
  const criteria: GradingCriterion[] = rubric.map((c) => {
    const r = byId.get(c.id)
    const missing: GradingCriterion = { id: c.id, status: "missing", points: 0, evidence: null }
    if (!r || r.status === "missing") return missing
    if (!evidenceInAnswer(answer, r.evidence)) {
      fabricated.push(c.id)
      return missing
    }
    if (r.contradictsSources || opts.contradicted?.has(c.id)) {
      contradicted.push(c.id)
      return missing
    }
    const evidence = cleanEvidence(r.evidence as string)
    if (r.status === "met") return { id: c.id, status: "met", points: c.points, evidence }
    const claimed = Number.isFinite(r.points) ? r.points : 0
    if (claimed <= 0) return missing
    const credited = claimed >= c.points ? half(c.points / 2) : half(claimed)
    if (credited <= 0) return missing
    return { id: c.id, status: "partly", points: Math.min(credited, c.points), evidence }
  })
  return {
    criteria,
    score: criteria.reduce((s, c) => s + c.points, 0),
    maxScore: rubric.reduce((s, c) => s + c.points, 0),
    fabricated,
    contradicted,
  }
}

// ---- Feedback wording rules (4.3) ---------------------------------------------------

/** Praise phrases in the languages of the app. Words that are also subject terms (`perfect`, `super`) are not listed. */
const PRAISE =
  /\b(good (job|work)|well done|great (job|work|answer)|excellent (answer|work|job|explanation)|nice (job|work|answer)|awesome|bravo|congratulations|fantastic (job|work|answer)|you did (great|well)|gut gemacht|sehr gut gemacht|super gemacht|weiter so|gl(ü|ue)ckwunsch|ausgezeichnete? (antwort|arbeit|leistung)|gro(ß|ss)artige? (antwort|arbeit|leistung)|tolle (antwort|arbeit|leistung)|bien jou[eé]|muy bien|ottimo lavoro)\b/i

/** Drops sentences that grade the learner in words; null when nothing is left. */
export function stripPraise(text: string | null | undefined): string | null {
  if (!text) return null
  const kept = text
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter((s) => s !== "" && !PRAISE.test(s))
  const out = kept.join(" ").trim()
  return out === "" ? null : out
}

export const hasPraise = (text: string): boolean => PRAISE.test(text)

type Feedback = GradingResult["feedback"]

/**
 * Brings the model's feedback in line with the verified criteria: fixed key
 * order right, missing, wrong; no praise; nothing "right" when no criterion
 * earned points; nothing "missing" when none is open. `wrongExtra` carries notes
 * on content that contradicts the sources.
 */
export function normalizeFeedback(
  fb: { right?: string | null; missing?: string | null; wrong?: string | null } | undefined,
  criteria: readonly GradingCriterion[],
  rubric: readonly RubricCriterionInput[],
  wrongExtra: readonly string[] = []
): Feedback {
  const anyCredit = criteria.some((c) => c.status !== "missing")
  const anyOpen = criteria.some((c) => c.status !== "met")
  let right = stripPraise(fb?.right)
  let missing = stripPraise(fb?.missing)
  const wrongParts = [stripPraise(fb?.wrong), ...wrongExtra.map((w) => stripPraise(w))].filter((w): w is string => !!w)
  if (!anyCredit) right = null
  if (!anyOpen) missing = null
  else if (!missing) {
    // The model left out what is missing: name the open criteria (rubric text is in the course language).
    missing = rubric
      .filter((r) => criteria.find((c) => c.id === r.id)?.status !== "met")
      .map((r) => r.text.replace(/[.\s]+$/, ""))
      .join("; ")
  }
  // Key order is part of the contract (right, missing, wrong).
  return { right, missing, wrong: wrongParts.length ? wrongParts.join(" ") : null }
}

/**
 * Feedback of the coaching checks (F14, F15) in the same fixed order. `open`
 * names what is missing (used when the model left that part out), `wrongNotes`
 * explains verified errors (used when the model left that part out).
 */
export function normalizeCoachFeedback(
  fb: { right?: string | null; missing?: string | null; wrong?: string | null } | undefined,
  facts: { hasRight: boolean; open: readonly string[]; wrongNotes: readonly string[] }
): Feedback {
  const right = facts.hasRight ? stripPraise(fb?.right) : null
  let missing = facts.open.length > 0 ? stripPraise(fb?.missing) : null
  if (facts.open.length > 0 && !missing) missing = facts.open.join("; ")
  let wrong = facts.wrongNotes.length > 0 ? stripPraise(fb?.wrong) : null
  if (facts.wrongNotes.length > 0 && !wrong) wrong = facts.wrongNotes.map((n) => stripPraise(n)).filter(Boolean).join(" ") || null
  return { right, missing, wrong }
}

/** Maps the model's chunk ids to citations; criteria sources are the fallback. */
export function citationsFor(
  chunkIds: readonly string[],
  chunks: readonly GradingChunk[],
  fallback: readonly { chunk_id: string; material_id: string; locator?: string }[] = []
): SourceCitation[] {
  const byId = new Map(chunks.map((c) => [c.id, c]))
  const seen = new Set<string>()
  const out: SourceCitation[] = []
  const add = (chunkId: string, materialId: string | undefined, locator?: ChunkLocator | null) => {
    if (seen.has(chunkId) || !materialId) return
    seen.add(chunkId)
    out.push({ chunkId, materialId, ...(locator ? { locator } : {}) })
  }
  for (const id of chunkIds) {
    const c = byId.get(id)
    if (c) add(c.id, c.materialId, c.locator)
  }
  if (out.length === 0) for (const f of fallback) add(f.chunk_id, f.material_id)
  return out
}
