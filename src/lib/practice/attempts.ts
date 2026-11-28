/**
 * Recording attempts (concept 7.4, data-model "Attempts"). One entry point,
 * `recordAttempt`, for cards, questions, unit blocks and element checks:
 * an append-only insert guarded by the per-user idempotency key and the
 * memory-state update, in ONE transaction with the affected rows locked.
 *
 * Multi-element rule (data-model open point "several knowledge elements per
 * item"): every element linked to the item through `item_element` receives
 * the rating of the attempt. Unit blocks are not rated one by one: they are
 * rated when the unit is finished (`completeUnit`), where several blocks that
 * hit the same element give it their lowest rating, once per unit.
 *
 * Transition: an item migrated from a 1.x flashcard (`legacy_ref` =
 * "flashcard:<id>") also writes the same FSRS result to its flashcard row, and
 * the flashcard is the base of the computation while the 1.x tables are live.
 *
 * Deterministic, no model calls: works with the AI switched off.
 */
import { and, between, eq, inArray, sql } from "drizzle-orm"
import { db as appDb } from "@/db"
import { attempt, deck, flashcard, item, itemElement, knowledgeElement, unit } from "@/db/schema"
import { parseLegacyRef, type AttemptConfidence, type AttemptOwnerType, type FsrsRating } from "@/lib/model"
import { ratingsForUnit, type LufUnit, type RecordedBlockResult } from "@/lib/luf"
import { inTransaction, type Tx } from "./db"
import { lockMemoryStates, markIntroduced, writeMemoryState } from "./memory"
import {
  applyRating,
  assertAttemptTime,
  decideSchedule,
  pickMemory,
  type MemoryFields,
  type ScheduleDecision,
} from "./scheduling"
import { FSRS_RATINGS } from "@/lib/model"

export class PracticeNotFoundError extends Error {
  constructor(what: string) {
    super(`Not found: ${what}`)
    this.name = "PracticeNotFoundError"
  }
}

export type RecordAttemptInput = {
  userId: string
  ownerType: AttemptOwnerType
  ownerId: string
  blockId?: string | null
  answer: unknown
  /** Points reached; null = open answer waiting for its grading. */
  score: number | null
  maxScore: number | null
  /** 1-based attempt on this block (7.4: correct on the second try → hard). */
  attemptNo?: number
  confidence?: AttemptConfidence | null
  durationMs?: number | null
  /** The learner's time of the attempt (offline: when it happened, not the sync). */
  attemptedAt: Date
  /** Client-generated, unique per user: a replay returns the original result. */
  idempotencyKey: string
  mockExamId?: string | null
  /** Cards: the learner's own rating (1–4, the only source of `easy`). */
  learnerRating?: FsrsRating | null
  /** false for unscored blocks and `explore` steps: recorded, no schedule effect. */
  scored?: boolean
}

export type AppliedRating = {
  knowledgeElementId: string
  /** Rating given to FSRS (after the "sure and wrong" extra step). */
  rating: FsrsRating
  due: Date
}

export type RecordAttemptResult = {
  attemptId: string
  /** true when the idempotency key was seen before: nothing changed. */
  replay: boolean
  /** FSRS rating stored on the attempt (null = no schedule effect). */
  rating: number | null
  applied: AppliedRating[]
  /** Why the schedule was not touched (when `applied` is empty). */
  skipped?: Exclude<ScheduleDecision, { affects: true }>["reason"] | "out_of_order" | "no_element"
  calibrationFlag: boolean
}

type Target = {
  moduleId: string | null
  elementIds: string[]
  /** 1.x flashcard mirrored by this item, if any. */
  legacyCardId: string | null
  isUnitBlock: boolean
}

async function resolveTarget(tx: Tx, input: RecordAttemptInput): Promise<Target> {
  const { userId, ownerType, ownerId } = input
  if (ownerType === "item") {
    const [row] = await tx
      .select({ id: item.id, moduleId: item.moduleId, legacyRef: item.legacyRef })
      .from(item)
      .where(and(eq(item.id, ownerId), eq(item.userId, userId)))
    if (!row) throw new PracticeNotFoundError("item")
    const links = await tx
      .select({ ke: itemElement.knowledgeElementId })
      .from(itemElement)
      .where(eq(itemElement.itemId, ownerId))
    const legacy = row.legacyRef ? parseLegacyRef(row.legacyRef) : null
    return {
      moduleId: row.moduleId,
      elementIds: links.map((l) => l.ke).sort(),
      legacyCardId: legacy?.source === "flashcard" ? legacy.id : null,
      isUnitBlock: false,
    }
  }
  if (ownerType === "unit") {
    const [row] = await tx
      .select({ id: unit.id, moduleId: unit.moduleId })
      .from(unit)
      .where(and(eq(unit.id, ownerId), eq(unit.userId, userId)))
    if (!row) throw new PracticeNotFoundError("unit")
    const links = await tx
      .select({ ke: itemElement.knowledgeElementId, blockId: itemElement.blockId })
      .from(itemElement)
      .where(eq(itemElement.unitId, ownerId))
    const blockLinks = links.filter((l) => input.blockId != null && l.blockId === input.blockId)
    return {
      moduleId: row.moduleId,
      elementIds: blockLinks.map((l) => l.ke).sort(),
      legacyCardId: null,
      isUnitBlock: input.blockId != null,
    }
  }
  if (ownerType === "knowledge_element") {
    const [row] = await tx
      .select({ id: knowledgeElement.id, moduleId: knowledgeElement.moduleId })
      .from(knowledgeElement)
      .where(and(eq(knowledgeElement.id, ownerId), eq(knowledgeElement.userId, userId)))
    if (!row) throw new PracticeNotFoundError("knowledge_element")
    return { moduleId: row.moduleId, elementIds: [row.id], legacyCardId: null, isUnitBlock: false }
  }
  // topic / mock_exam: recorded as history, no element of their own.
  return { moduleId: null, elementIds: [], legacyCardId: null, isUnitBlock: false }
}

/** Locks the 1.x flashcard of a migrated card (lock order: flashcard first). */
async function lockLegacyCard(tx: Tx, userId: string, cardId: string): Promise<MemoryFields | null> {
  const [row] = await tx
    .select({ card: flashcard })
    .from(flashcard)
    .innerJoin(deck, eq(deck.id, flashcard.deckId))
    .where(and(eq(flashcard.id, cardId), eq(deck.userId, userId)))
    .for("update", { of: flashcard })
  return row ? pickMemory(row.card) : null
}

/** The stored outcome of an attempt seen before (idempotent replay). */
async function existingResult(tx: Tx, userId: string, key: string): Promise<RecordAttemptResult> {
  const [row] = await tx
    .select({ id: attempt.id, rating: attempt.rating })
    .from(attempt)
    .where(and(eq(attempt.userId, userId), eq(attempt.idempotencyKey, key)))
  if (!row) throw new Error("idempotency conflict without a row")
  return { attemptId: row.id, replay: true, rating: row.rating, applied: [], calibrationFlag: false }
}

/**
 * Records one attempt and applies its rating. Pass `tx` to join a caller's
 * transaction (the 1.x dual-write does); otherwise it opens its own.
 */
export async function recordAttempt(
  input: RecordAttemptInput,
  opts: { tx?: Tx; now?: Date; db?: typeof appDb } = {}
): Promise<RecordAttemptResult> {
  assertAttemptTime(input.attemptedAt, opts.now)
  if (!input.idempotencyKey || input.idempotencyKey.length > 200) throw new Error("invalid idempotency key")
  return inTransaction(opts.db ?? appDb, opts.tx, async (tx) => {
    const target = await resolveTarget(tx, input)
    let decision = decideSchedule({
      learnerRating: input.learnerRating,
      scored: input.scored,
      score: input.score,
      maxScore: input.maxScore,
      attemptNo: input.attemptNo,
      confidence: input.confidence,
    })
    if (target.isUnitBlock && decision.affects) decision = { affects: false, reason: "deferred_to_unit" }

    // Lock order: flashcard → memory_state (same as reviewLegacyCard).
    const legacyBase =
      decision.affects && target.legacyCardId ? await lockLegacyCard(tx, input.userId, target.legacyCardId) : null
    const states = decision.affects
      ? await lockMemoryStates(tx, input.userId, target.elementIds, input.attemptedAt)
      : new Map()

    let skipped: RecordAttemptResult["skipped"]
    let plan: { id: string; ke: string; fields: MemoryFields; rating: FsrsRating }[] = []
    let storedRating: number | null = null
    if (!decision.affects) skipped = decision.reason
    else if (target.elementIds.length === 0) skipped = "no_element"
    else {
      const bases = target.elementIds.map((ke) => {
        const s = states.get(ke)!
        return { s, base: legacyBase && target.elementIds.length === 1 ? legacyBase : pickMemory(s) }
      })
      // Out of order (an offline replay older than a review already applied):
      // keep it as history, never rewind the schedule.
      const late = bases.some(
        ({ base }) => base.lastReview != null && input.attemptedAt.getTime() < base.lastReview.getTime()
      )
      if (late) skipped = "out_of_order"
      else {
        plan = bases.map(({ s, base }) => {
          const r = applyRating(base, decision.rating, input.attemptedAt, decision.extraShortenSteps)
          return { id: s.id, ke: s.knowledgeElementId, fields: r.fields, rating: r.appliedRating }
        })
        storedRating = plan[0]!.rating
      }
    }

    const inserted = await tx
      .insert(attempt)
      .values({
        userId: input.userId,
        moduleId: target.moduleId,
        ownerType: input.ownerType,
        ownerId: input.ownerId,
        blockId: input.blockId ?? null,
        knowledgeElementId: target.elementIds.length === 1 ? target.elementIds[0]! : null,
        mockExamId: input.mockExamId ?? null,
        answer: input.answer ?? null,
        score: input.score,
        maxScore: input.maxScore,
        attemptNo: input.attemptNo ?? 1,
        confidence: input.confidence ?? null,
        durationMs: input.durationMs ?? null,
        rating: storedRating,
        // Null only while an open answer waits for its grading (applyGrading).
        gradedAt: input.score != null || input.learnerRating != null ? input.attemptedAt : null,
        idempotencyKey: input.idempotencyKey,
        attemptedAt: input.attemptedAt,
      })
      .onConflictDoNothing({ target: [attempt.userId, attempt.idempotencyKey] })
      .returning({ id: attempt.id })
    if (inserted.length === 0) return existingResult(tx, input.userId, input.idempotencyKey)

    for (const p of plan) await writeMemoryState(tx, p.id, p.fields, p.rating)
    if (legacyBase && plan.length === 1) {
      await tx.update(flashcard).set(pickMemory(plan[0]!.fields)).where(eq(flashcard.id, target.legacyCardId!))
    }
    return {
      attemptId: inserted[0]!.id,
      replay: false,
      rating: storedRating,
      applied: plan.map((p) => ({ knowledgeElementId: p.ke, rating: p.rating, due: p.fields.due })),
      ...(skipped ? { skipped } : {}),
      calibrationFlag: decision.affects ? decision.calibrationFlag : false,
    }
  })
}

// ---- Units -------------------------------------------------------------------

export type CompleteUnitInput = {
  userId: string
  unitId: string
  /** Block attempts of this run are those recorded in [startedAt, finishedAt]. */
  startedAt: Date
  finishedAt: Date
  idempotencyKey: string
}

export type CompleteUnitResult = {
  attemptId: string
  replay: boolean
  applied: AppliedRating[]
  introduced: string[]
  unlinkedBlockIds: string[]
}

function toLufConfidence(c: AttemptConfidence | null): RecordedBlockResult["confidence"] {
  if (c == null) return undefined
  return c === "sure" ? "sure" : "unsure"
}

/**
 * Finishes a unit run: rates each element touched by its scored, non-explore
 * blocks once — the lowest rating among those blocks (luf `ratingsForUnit`,
 * which also folds in the confidence step) — and marks all of the unit's
 * elements as introduced. Results come from the block attempts stored on the
 * server (the server's scores are authoritative); open blocks still waiting
 * for a grading are rated later by `applyGrading`. Idempotent: the run is
 * recorded as one unit-level attempt (block_id null) under `idempotencyKey`.
 */
export async function completeUnit(
  input: CompleteUnitInput,
  opts: { tx?: Tx; now?: Date; db?: typeof appDb } = {}
): Promise<CompleteUnitResult> {
  assertAttemptTime(input.finishedAt, opts.now)
  return inTransaction(opts.db ?? appDb, opts.tx, async (tx) => {
    const [u] = await tx
      .select()
      .from(unit)
      .where(and(eq(unit.id, input.unitId), eq(unit.userId, input.userId)))
    if (!u || !u.luf) throw new PracticeNotFoundError("unit")
    const doc = u.luf as unknown as LufUnit

    const rows = await tx
      .select()
      .from(attempt)
      .where(
        and(
          eq(attempt.userId, input.userId),
          eq(attempt.ownerType, "unit"),
          eq(attempt.ownerId, input.unitId),
          sql`${attempt.blockId} IS NOT NULL`,
          between(attempt.attemptedAt, input.startedAt, input.finishedAt)
        )
      )
      .orderBy(attempt.attemptedAt, attempt.attemptNo)
    // The last attempt per block counts.
    const last = new Map<string, (typeof rows)[number]>()
    for (const r of rows) last.set(r.blockId!, r)
    const results: RecordedBlockResult[] = []
    for (const r of last.values()) {
      if (r.score == null || r.maxScore == null) continue
      results.push({
        blockId: r.blockId!,
        correct: r.maxScore > 0 && r.score >= r.maxScore,
        score: r.score,
        maxScore: r.maxScore,
        attempts: r.attemptNo,
        confidence: toLufConfidence(r.confidence),
      })
    }
    const ratings = ratingsForUnit(doc, results)
    const links = await tx
      .select({ ke: itemElement.knowledgeElementId })
      .from(itemElement)
      .where(eq(itemElement.unitId, input.unitId))
    const unitElements = [
      ...new Set([...(doc.knowledge_element_ids ?? []), ...links.map((l) => l.ke), ...ratings.elements.map((e) => e.knowledgeElementId)]),
    ]
    // Only elements of this user can be rated.
    const own = unitElements.length
      ? (
          await tx
            .select({ id: knowledgeElement.id })
            .from(knowledgeElement)
            .where(and(eq(knowledgeElement.userId, input.userId), inArray(knowledgeElement.id, unitElements)))
        ).map((r) => r.id)
      : []
    const ownSet = new Set(own)

    const states = await lockMemoryStates(
      tx,
      input.userId,
      ratings.elements.map((e) => e.knowledgeElementId).filter((id) => ownSet.has(id)),
      input.finishedAt
    )
    const plan: { id: string; ke: string; fields: MemoryFields; rating: FsrsRating; blockIds: string[] }[] = []
    for (const e of ratings.elements) {
      const s = states.get(e.knowledgeElementId)
      if (!s) continue
      if (s.lastReview && input.finishedAt.getTime() < s.lastReview.getTime()) continue
      const r = applyRating(pickMemory(s), FSRS_RATINGS[e.rating], input.finishedAt, e.extraShortenSteps)
      plan.push({ id: s.id, ke: e.knowledgeElementId, fields: r.fields, rating: r.appliedRating, blockIds: e.blockIds })
    }

    const inserted = await tx
      .insert(attempt)
      .values({
        userId: input.userId,
        moduleId: u.moduleId,
        ownerType: "unit",
        ownerId: input.unitId,
        blockId: null,
        answer: {
          kind: "unit_complete",
          startedAt: input.startedAt.toISOString(),
          elements: plan.map((p) => ({ knowledgeElementId: p.ke, rating: p.rating, blockIds: p.blockIds })),
        },
        idempotencyKey: input.idempotencyKey,
        attemptedAt: input.finishedAt,
      })
      .onConflictDoNothing({ target: [attempt.userId, attempt.idempotencyKey] })
      .returning({ id: attempt.id })
    if (inserted.length === 0) {
      const [row] = await tx
        .select({ id: attempt.id })
        .from(attempt)
        .where(and(eq(attempt.userId, input.userId), eq(attempt.idempotencyKey, input.idempotencyKey)))
      return { attemptId: row!.id, replay: true, applied: [], introduced: [], unlinkedBlockIds: ratings.unlinkedBlockIds }
    }
    for (const p of plan) await writeMemoryState(tx, p.id, p.fields, p.rating)
    await markIntroduced(tx, input.userId, own, input.finishedAt)
    return {
      attemptId: inserted[0]!.id,
      replay: false,
      applied: plan.map((p) => ({ knowledgeElementId: p.ke, rating: p.rating, due: p.fields.due })),
      introduced: own,
      unlinkedBlockIds: ratings.unlinkedBlockIds,
    }
  })
}
