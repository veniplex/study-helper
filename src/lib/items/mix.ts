import { COGNITIVE_LEVELS, type CognitiveLevel, type KnowledgeType } from "@/lib/model"
import { ITEM_TARGET } from "./types"

/**
 * The arithmetic of "how many items, of which level, for which element" (concept
 * 4.2: target mix per topic 30/40/30). Pure and deterministic, so the counts are
 * decided in code and the model is asked for exactly those (an `item` count it
 * returns beyond the slots is dropped; one it leaves out is simply missing and a
 * later run adds it).
 */

export type LevelCounts = Record<CognitiveLevel, number>

const zero = (): LevelCounts => ({ recall: 0, understand: 0, apply: 0 })

/** Questions a topic should have in total: 1.5 per element, within 3..30 (never more than the model could vary). */
export function questionTarget(elementCount: number): number {
  if (elementCount <= 0) return 0
  const raw = Math.round(elementCount * ITEM_TARGET.questionsPerElement)
  return Math.min(ITEM_TARGET.maxQuestionsPerTopic, Math.max(ITEM_TARGET.minQuestionsPerTopic, raw))
}

/** Cards an element should have: one atomic card, two when the statement is long enough to hold two ideas. */
export function cardTarget(statement: string): number {
  return statement.trim().length > 280 ? 2 : 1
}

/**
 * Splits `total` over the levels by `mix` with the largest-remainder method, so
 * the counts always add up to `total` and ties go to the later (harder) level
 * the less. A mix that does not add up to 1 is normalised.
 */
export function levelTargets(total: number, mix: Partial<LevelCounts> = ITEM_TARGET.levelMix): LevelCounts {
  const n = Math.max(0, Math.floor(total))
  const weights = COGNITIVE_LEVELS.map((l) => Math.max(0, mix[l] ?? 0))
  const sum = weights.reduce((a, b) => a + b, 0)
  const shares = sum > 0 ? weights.map((w) => w / sum) : [1 / 3, 1 / 3, 1 / 3]
  const exact = shares.map((s) => s * n)
  const counts = exact.map((e) => Math.floor(e + 1e-9))
  let left = n - counts.reduce((a, b) => a + b, 0)
  const order = exact
    .map((e, i) => ({ i, rem: e - Math.floor(e + 1e-9) }))
    // Larger remainder first; on a tie the middle level (understand) wins, then recall, then apply.
    .sort((a, b) => b.rem - a.rem || [1, 0, 2].indexOf(a.i) - [1, 0, 2].indexOf(b.i))
  for (let k = 0; left > 0; k = (k + 1) % order.length, left--) counts[order[k]!.i]!++
  return { recall: counts[0]!, understand: counts[1]!, apply: counts[2]! }
}

/** What is still missing per level: target minus what already exists, never negative. */
export function missingByLevel(target: LevelCounts, existing: Partial<LevelCounts>): LevelCounts {
  const out = zero()
  for (const l of COGNITIVE_LEVELS) out[l] = Math.max(0, target[l] - (existing[l] ?? 0))
  return out
}

export type SlotElement = { id: string; type: KnowledgeType; difficulty: number | null }
export type Slot = { key: string; elementId: string; level: CognitiveLevel }

/**
 * Turns the missing counts into slots (element + level). Elements with the fewest
 * questions so far get the next slot (so coverage is even); within that, the
 * easier elements come first. Levels are then handed out from `recall` to
 * `apply` along the same order, so hard elements and later questions get the
 * higher levels. Deterministic for equal input.
 */
export function planSlots(args: {
  elements: SlotElement[]
  /** Existing live questions per element id. */
  existing: ReadonlyMap<string, number>
  missing: LevelCounts
  /** Slot keys start with this (S1, S2, ...). */
  prefix?: string
}): Slot[] {
  const total = COGNITIVE_LEVELS.reduce((s, l) => s + args.missing[l], 0)
  if (total === 0 || args.elements.length === 0) return []
  const elements = [...args.elements].sort(
    (a, b) => (a.difficulty ?? 3) - (b.difficulty ?? 3) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  )
  const load = new Map(elements.map((e) => [e.id, args.existing.get(e.id) ?? 0]))
  const picked: { element: SlotElement; round: number }[] = []
  for (let k = 0; k < total; k++) {
    let best = elements[0]!
    for (const e of elements) if ((load.get(e.id) ?? 0) < (load.get(best.id) ?? 0)) best = e
    picked.push({ element: best, round: load.get(best.id) ?? 0 })
    load.set(best.id, (load.get(best.id) ?? 0) + 1)
  }
  const ranked = picked
    .map((p, i) => ({ ...p, i, rank: p.round * 10 + (p.element.difficulty ?? 3) }))
    .sort((a, b) => a.rank - b.rank || a.i - b.i)
  const levels: CognitiveLevel[] = []
  for (const l of COGNITIVE_LEVELS) for (let k = 0; k < args.missing[l]; k++) levels.push(l)
  const prefix = args.prefix ?? "S"
  return ranked
    .map((p, n) => ({ elementId: p.element.id, level: levels[n]!, order: p.i }))
    .sort((a, b) => a.order - b.order)
    .map((s, n) => ({ key: `${prefix}${n + 1}`, elementId: s.elementId, level: s.level }))
}

/** Batch sizes of one model call (the same in the job and in the eval, so the numbers are comparable). */
export const BATCH = { cards: 8, questions: 6, chunksPerElement: 3, chunksPerCall: 14 } as const
