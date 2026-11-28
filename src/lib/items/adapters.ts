import type { CandidateQuestion, QuestionFailure, QuestionsRun } from "@/lib/llm/functions/generate-questions"
import type { CandidateCard, CardFailure, CardsRun } from "@/lib/llm/functions/generate-recall-cards"
import type { ItemCandidate, RepairFn } from "./pipeline"
import type { ItemMeta } from "./types"

/**
 * Glue between the function modules (F06, F07), which return model candidates and
 * a `repair` closure, and the validation pipeline, which works on `ItemCandidate`
 * and a keyed `RepairFn`. Shared by the job (`generate.ts`) and the eval.
 */

/** Cards -> candidates keyed `elementId#n`; repaired cards are matched back to the failing keys per element, in order. */
export function cardCandidates(run: CardsRun, meta?: ItemMeta): { candidates: ItemCandidate[]; repair: RepairFn } {
  const counter = new Map<string, number>()
  const byKey = new Map<string, CandidateCard>()
  const toCandidate = (key: string, c: CandidateCard): ItemCandidate => ({
    key,
    kind: "card",
    elementIds: [c.elementId],
    level: "recall",
    payload: { front: c.front, back: c.back, cardType: c.cardType },
    sourceChunkIds: c.sourceChunkIds,
    citedFallback: c.citedFallback,
    ...(meta ? { meta } : {}),
  })
  const candidates = run.candidates.map((c) => {
    const n = (counter.get(c.elementId) ?? 0) + 1
    counter.set(c.elementId, n)
    const key = `${c.elementId}#${n}`
    byKey.set(key, c)
    return toCandidate(key, c)
  })
  const repair: RepairFn = async (failures) => {
    const res = await run.repair(failures.map((f): CardFailure => ({ card: byKey.get(f.candidate.key) as CandidateCard, issues: f.failure.issues })))
    if (!res.ok) return res
    const queue = new Map<string, string[]>()
    for (const f of failures) {
      const el = f.candidate.elementIds[0] as string
      queue.set(el, [...(queue.get(el) ?? []), f.candidate.key])
    }
    const fixed: ItemCandidate[] = []
    for (const c of res.candidates) {
      const key = queue.get(c.elementId)?.shift()
      if (key) fixed.push(toCandidate(key, c))
    }
    return { ok: true, candidates: fixed, usage: res.usage }
  }
  return { candidates, repair }
}

/** Questions -> candidates keyed by slot; repaired questions come back keyed by the same slot. */
export function questionCandidates(run: QuestionsRun, meta?: ItemMeta): { candidates: ItemCandidate[]; repair: RepairFn } {
  const bySlot = new Map<string, CandidateQuestion>()
  const toCandidate = (c: CandidateQuestion): ItemCandidate => ({
    key: c.slotKey,
    kind: "question",
    elementIds: [c.elementId],
    level: c.level,
    payload: c.block,
    explanation: c.explanation,
    sourceChunkIds: c.sourceChunkIds,
    citedFallback: c.citedFallback,
    allowedForms: c.forms,
    ...(meta ? { meta } : {}),
  })
  const candidates = run.candidates.map((c) => {
    bySlot.set(c.slotKey, c)
    return toCandidate(c)
  })
  const repair: RepairFn = async (failures) => {
    const res = await run.repair(failures.map((f): QuestionFailure => ({ candidate: bySlot.get(f.candidate.key) as CandidateQuestion, issues: f.failure.issues })))
    if (!res.ok) return res
    return { ok: true, candidates: res.candidates.map(toCandidate), usage: res.usage }
  }
  return { candidates, repair }
}
