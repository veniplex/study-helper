/**
 * From attempts to the schedule (spec 7.4). `easy` is never produced here: only the learner sets it, on cards.
 */
import { isInputBlock, isScored, walkBlocks } from "./blocks"
import type { InputBlock, LufUnit } from "./types"

export type FsrsRating = "again" | "hard" | "good"
export type Confidence = "sure" | "unsure"

export interface BlockOutcome {
  /** Fully correct on the last attempt. */
  correct: boolean
  score: number
  maxScore: number
  /** Number of checks used. */
  attempts: number
}

const ORDER: Record<FsrsRating, number> = { again: 0, hard: 1, good: 2 }

/**
 * Wrong after all attempts is `again`; correct on a later attempt, or a score from 50 to 79 percent, is `hard`;
 * correct on the first attempt, or a score of 80 percent and above, is `good`.
 */
export function ratingForOutcome(o: BlockOutcome): FsrsRating {
  if (o.correct) return o.attempts <= 1 ? "good" : "hard"
  const pct = o.maxScore > 0 ? o.score / o.maxScore : 0
  if (pct >= 0.8) return "good"
  if (pct >= 0.5) return "hard"
  return "again"
}

export interface RatingAdjustment {
  rating: FsrsRating
  /** Extra steps by which the scheduler shortens the next interval ("sure" and wrong). */
  extraShortenSteps: 0 | 1
  /** The learner was sure and wrong: count for calibration stats. */
  calibrationFlag: boolean
}

/** Confidence, when asked: "sure" and wrong shortens the next interval by one extra step and flags the element. */
export function adjustForConfidence(rating: FsrsRating, outcome: BlockOutcome, confidence?: Confidence): RatingAdjustment {
  const sureAndWrong = confidence === "sure" && !outcome.correct
  return { rating, extraShortenSteps: sureAndWrong ? 1 : 0, calibrationFlag: sureAndWrong }
}

/** Whether a block of a step of this kind may influence the schedule: scored, and not in an `explore` step. */
export function affectsSchedule(block: InputBlock, stepKind: string): boolean {
  return stepKind !== "explore" && isScored(block)
}

export interface RecordedBlockResult extends BlockOutcome {
  blockId: string
  confidence?: Confidence | undefined
}

export interface ElementRating extends RatingAdjustment {
  knowledgeElementId: string
  blockIds: string[]
}

export interface UnitRatings {
  /** One entry per knowledge element touched by a schedule-relevant block. */
  elements: ElementRating[]
  /** Scored blocks that count but have no knowledge element (neither on the block nor a single one on the unit). */
  unlinkedBlockIds: string[]
}

/**
 * Ratings per knowledge element after a unit. A block's element is its `knowledge_element_id`, or the unit's
 * only element when the unit has exactly one. An element touched by several blocks gets the lowest rating of its
 * blocks; its confidence flags are combined.
 */
export function ratingsForUnit(unit: LufUnit, results: readonly RecordedBlockResult[]): UnitRatings {
  const byBlock = new Map(results.map((r) => [r.blockId, r]))
  const perElement = new Map<string, ElementRating>()
  const unlinked: string[] = []
  const only = unit.knowledge_element_ids.length === 1 ? (unit.knowledge_element_ids[0] as string) : undefined
  for (const loc of walkBlocks(unit)) {
    if (loc.nested || !isInputBlock(loc.block)) continue
    const step = unit.steps[loc.stepIndex]
    if (!step || !affectsSchedule(loc.block, step.kind)) continue
    const res = byBlock.get(loc.block.id)
    if (!res) continue
    const ke = loc.block.knowledge_element_id ?? only
    if (!ke) {
      unlinked.push(loc.block.id)
      continue
    }
    const adj = adjustForConfidence(ratingForOutcome(res), res, res.confidence)
    const cur = perElement.get(ke)
    if (!cur) perElement.set(ke, { knowledgeElementId: ke, blockIds: [loc.block.id], ...adj })
    else {
      cur.blockIds.push(loc.block.id)
      if (ORDER[adj.rating] < ORDER[cur.rating]) cur.rating = adj.rating
      cur.extraShortenSteps = cur.extraShortenSteps || adj.extraShortenSteps ? 1 : 0
      cur.calibrationFlag = cur.calibrationFlag || adj.calibrationFlag
    }
  }
  return { elements: [...perElement.values()], unlinkedBlockIds: unlinked }
}
