/**
 * The steps of the 1.x → 2.0 data migration (docs/rework/data-model.md,
 * "What the data-migration job has to do"). Each batch is one transaction:
 * pick the next N legacy rows that have no 2.0 counterpart yet (anti-join on
 * `legacy_ref` / the attempt idempotency key), copy them with the pure
 * mappers of @/lib/model, verify the batch, commit. That makes every step
 * idempotent and resumable without a cursor: a killed batch rolls back and
 * the next run picks the same rows again; a finished one is never picked again.
 *
 * Safe while the app is in use: 1.x rows are only read (plus
 * `module_goal.format`), and the cards of a batch are locked FOR SHARE, so a
 * concurrent review either finishes before the copy (and the copy sees its
 * result) or waits for the commit (and then finds the item and dual-writes).
 */
import { and, eq, inArray, sql } from "drizzle-orm"
import type { db as appDb } from "@/db"
import {
  attempt,
  item,
  itemElement,
  knowledgeElement,
  moduleGoal,
} from "@/db/schema"
import {
  examFormatFromGoalType,
  legacyCardPayload,
  legacyQuestionPayload,
  legacyRef,
  memoryStateFromFlashcard,
  type ContentOrigin,
} from "@/lib/model"
import type { GoalType, QuestionKind } from "@/db/schema"
import { sameMemory, type MemoryFields } from "@/lib/practice/scheduling"
import type { Tx } from "@/lib/practice/db"

export const TITLE_MAX = 200

export class MigrationMismatchError extends Error {
  constructor(
    readonly step: string,
    readonly detail: string
  ) {
    super(`v2 migration verification failed in ${step}: ${detail}`)
    this.name = "MigrationMismatchError"
  }
}

export type BatchResult = { seen: number; created: number; existing: number }

export type StepContext = {
  db: typeof appDb
  userId: string
  batchSize: number
  /** Test hook: runs inside the batch transaction right before COMMIT. */
  beforeCommit?: (step: string, batchNo: number, tx: Tx) => Promise<void> | void
}

const rowsOf = <T>(r: unknown) => r as T[]

function truncate(s: string, max = TITLE_MAX): string {
  const t = s.trim()
  return t.length <= max ? t : `${t.slice(0, max - 1)}…`
}

/** Serializes batches of one user's migration across processes. */
async function lockUser(tx: Tx, userId: string) {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('v2-migration'), hashtext(${userId}))`)
}

type CardRow = {
  id: string
  deck_id: string
  front: string
  back: string
  created_at: Date
  module_id: string | null
  due: Date
  stability: number
  difficulty: number
  elapsed_days: number
  scheduled_days: number
  learning_steps: number
  reps: number
  lapses: number
  state: number
  last_review: Date | null
}

const toFields = (r: CardRow): MemoryFields => ({
  due: new Date(r.due),
  stability: r.stability,
  difficulty: r.difficulty,
  elapsedDays: r.elapsed_days,
  scheduledDays: r.scheduled_days,
  learningSteps: r.learning_steps,
  reps: r.reps,
  lapses: r.lapses,
  state: r.state,
  lastReview: r.last_review ? new Date(r.last_review) : null,
})

/** md5 over the FSRS fields, the same text form on both sides. */
const FSRS_TEXT = (p: string) =>
  `concat_ws('|', extract(epoch from ${p}.due)::numeric, ${p}.stability, ${p}.difficulty, ${p}.elapsed_days, ${p}.scheduled_days, ${p}.learning_steps, ${p}.reps, ${p}.lapses, ${p}.state, coalesce(extract(epoch from ${p}.last_review)::numeric::text, '-'))`

/**
 * Cards imported from Anki (`importAnkiDeck`) are inserted in one statement
 * (same created_at) and followed by an audit entry "<deck> (+N Anki)". A card
 * is `anki` when its deck has such an entry within 5 minutes after the
 * card's created_at and N equals the size of its created_at group. Audit
 * entries past the retention window are gone: those cards stay `legacy`.
 */
async function ankiCardIds(tx: Tx, userId: string, ids: string[]): Promise<Set<string>> {
  if (ids.length === 0) return new Set()
  const rows = rowsOf<{ id: string }>(
    await tx.execute(sql`
      SELECT f.id FROM flashcard f
      WHERE f.id IN (${sql.join(ids.map((i) => sql`${i}`), sql`, `)})
        AND EXISTS (
          SELECT 1 FROM audit_log al
          WHERE al.user_id = ${userId} AND al.entity_type = 'deck' AND al.entity_id = f.deck_id
            AND al.created_at >= f.created_at AND al.created_at < f.created_at + interval '5 minutes'
            AND al.entity_label LIKE '%(+' || (
              SELECT count(*) FROM flashcard f2 WHERE f2.deck_id = f.deck_id AND f2.created_at = f.created_at
            ) || ' Anki)'
        )`)
  )
  return new Set(rows.map((r) => r.id))
}

/** Step 1: flashcard → knowledge_element + item + item_element + memory_state (1:1 copy). */
export async function migrateCardBatch(ctx: StepContext, batchNo: number): Promise<BatchResult> {
  return ctx.db.transaction(async (tx) => {
    await lockUser(tx, ctx.userId)
    const cards = rowsOf<CardRow>(
      await tx.execute(sql`
        SELECT f.id, f.deck_id, f.front, f.back, f.created_at, d.module_id,
               f.due, f.stability, f.difficulty, f.elapsed_days, f.scheduled_days,
               f.learning_steps, f.reps, f.lapses, f.state, f.last_review
        FROM flashcard f JOIN deck d ON d.id = f.deck_id
        WHERE d.user_id = ${ctx.userId}
          AND NOT EXISTS (SELECT 1 FROM item i WHERE i.legacy_ref = 'flashcard:' || f.id)
        ORDER BY f.id
        LIMIT ${ctx.batchSize}
        FOR SHARE OF f`)
    )
    if (cards.length === 0) return { seen: 0, created: 0, existing: 0 }
    const ids = cards.map((c) => c.id)
    const anki = await ankiCardIds(tx, ctx.userId, ids)
    const lastRatings = new Map(
      rowsOf<{ card_id: string; rating: number }>(
        await tx.execute(sql`
          SELECT DISTINCT ON (card_id) card_id, rating FROM review_log
          WHERE card_id IN (${sql.join(ids.map((i) => sql`${i}`), sql`, `)})
          ORDER BY card_id, reviewed_at DESC, id DESC`)
      ).map((r) => [r.card_id, r.rating])
    )

    const refs = ids.map((id) => legacyRef("flashcard", id))
    const inserted = await tx
      .insert(knowledgeElement)
      .values(
        cards.map((c) => ({
          userId: ctx.userId,
          moduleId: c.module_id,
          topicId: null,
          type: "fact" as const,
          title: truncate(c.front) || "—",
          statement: c.back,
          status: "ready" as const,
          origin: "legacy" as const,
          legacyRef: legacyRef("flashcard", c.id),
        }))
      )
      .onConflictDoNothing()
      .returning({ id: knowledgeElement.id })
    const elements = await tx
      .select({ id: knowledgeElement.id, ref: knowledgeElement.legacyRef })
      .from(knowledgeElement)
      .where(inArray(knowledgeElement.legacyRef, refs))
    const elementByRef = new Map(elements.map((e) => [e.ref!, e.id]))

    await tx
      .insert(item)
      .values(
        cards.map((c) => ({
          userId: ctx.userId,
          moduleId: c.module_id,
          deckId: c.deck_id,
          kind: "card" as const,
          payload: legacyCardPayload(c),
          status: "ready" as const,
          origin: (anki.has(c.id) ? "anki" : "legacy") as ContentOrigin,
          legacyRef: legacyRef("flashcard", c.id),
        }))
      )
      .onConflictDoNothing()
    const items = await tx
      .select({ id: item.id, ref: item.legacyRef })
      .from(item)
      .where(inArray(item.legacyRef, refs))
    const itemByRef = new Map(items.map((i) => [i.ref!, i.id]))

    await tx
      .insert(itemElement)
      .values(refs.map((r) => ({ itemId: itemByRef.get(r)!, knowledgeElementId: elementByRef.get(r)! })))
      .onConflictDoNothing()
    // The FSRS columns are copied inside the database (INSERT … SELECT), not
    // through JS: 1.x timestamps such as the `due` of a never-reviewed card
    // (defaultNow) carry microseconds, which a JS Date would cut off. This
    // is exactly `memoryStateFromFlashcard`, the documented 1:1 mapping.
    const fields = Object.keys(memoryStateFromFlashcard(toFields(cards[0]!)))
    if (fields.length !== 10) throw new Error("memoryStateFromFlashcard no longer 1:1")
    const ratingValues = sql.join(
      cards.map((c) => sql`(${c.id}, ${lastRatings.get(c.id) ?? null}::int)`),
      sql`, `
    )
    await tx.execute(sql`
      INSERT INTO memory_state (id, user_id, knowledge_element_id, due, stability, difficulty, elapsed_days,
                                scheduled_days, learning_steps, reps, lapses, state, last_review, last_rating)
      SELECT gen_random_uuid()::text, ${ctx.userId}, ke.id, f.due, f.stability, f.difficulty, f.elapsed_days,
             f.scheduled_days, f.learning_steps, f.reps, f.lapses, f.state, f.last_review, lr.rating
      FROM (VALUES ${ratingValues}) AS lr(card_id, rating)
      JOIN flashcard f ON f.id = lr.card_id
      JOIN knowledge_element ke ON ke.legacy_ref = 'flashcard:' || f.id
      ON CONFLICT (user_id, knowledge_element_id) DO NOTHING`)

    await verifyCards(tx, ctx.userId, cards, refs)
    await ctx.beforeCommit?.("cards", batchNo, tx)
    return { seen: cards.length, created: inserted.length, existing: cards.length - inserted.length }
  })
}

/** Counts and a checksum of the FSRS fields: every card of the batch equals its memory state. */
async function verifyCards(tx: Tx, userId: string, cards: CardRow[], refs: string[]) {
  const [counts] = rowsOf<{ items: number; links: number; states: number }>(
    await tx.execute(sql`
      SELECT count(DISTINCT i.id)::int AS items, count(DISTINCT ie.id)::int AS links, count(DISTINCT ms.id)::int AS states
      FROM item i
      LEFT JOIN item_element ie ON ie.item_id = i.id
      LEFT JOIN memory_state ms ON ms.knowledge_element_id = ie.knowledge_element_id AND ms.user_id = ${userId}
      WHERE i.legacy_ref IN (${sql.join(refs.map((r) => sql`${r}`), sql`, `)})`)
  )
  const n = cards.length
  if (!counts || counts.items !== n || counts.links !== n || counts.states !== n) {
    throw new MigrationMismatchError("cards", `expected ${n} items/links/states, got ${JSON.stringify(counts)}`)
  }
  const states = rowsOf<CardRow & { ref: string }>(
    await tx.execute(sql`
      SELECT i.legacy_ref AS ref, ms.due, ms.stability, ms.difficulty, ms.elapsed_days, ms.scheduled_days,
             ms.learning_steps, ms.reps, ms.lapses, ms.state, ms.last_review
      FROM item i JOIN item_element ie ON ie.item_id = i.id
      JOIN memory_state ms ON ms.knowledge_element_id = ie.knowledge_element_id AND ms.user_id = ${userId}
      WHERE i.legacy_ref IN (${sql.join(refs.map((r) => sql`${r}`), sql`, `)})`)
  )
  const byRef = new Map(states.map((s) => [s.ref, toFields(s)]))
  for (const c of cards) {
    const m = byRef.get(legacyRef("flashcard", c.id))
    if (!m || !sameMemory(toFields(c), m)) {
      throw new MigrationMismatchError("cards", `FSRS state of flashcard ${c.id} differs from its memory_state`)
    }
  }
  const [sums] = rowsOf<{ a: string; b: string }>(
    await tx.execute(sql`
      SELECT md5(string_agg(${sql.raw(FSRS_TEXT("f"))}, ',' ORDER BY f.id)) AS a,
             md5(string_agg(${sql.raw(FSRS_TEXT("ms"))}, ',' ORDER BY f.id)) AS b
      FROM flashcard f
      JOIN item i ON i.legacy_ref = 'flashcard:' || f.id
      JOIN item_element ie ON ie.item_id = i.id
      JOIN memory_state ms ON ms.knowledge_element_id = ie.knowledge_element_id AND ms.user_id = ${userId}
      WHERE f.id IN (${sql.join(cards.map((c) => sql`${c.id}`), sql`, `)})`)
  )
  if (!sums || sums.a !== sums.b) throw new MigrationMismatchError("cards", "FSRS checksum differs")
}

/** The statement of a question's synthetic element: the answer it checks. */
function questionStatement(q: { kind: QuestionKind; prompt: string; options: string[] | null; correct_index: number | null; reference_answer: string | null }): string {
  if (q.kind === "multiple_choice" && q.correct_index != null && q.options?.[q.correct_index]) return q.options[q.correct_index]!
  if (q.kind === "free_text" && q.reference_answer) return q.reference_answer
  return q.prompt
}

/** Step 2: question → knowledge_element + item (+ link). No memory state: questions start as new. */
export async function migrateQuestionBatch(ctx: StepContext, batchNo: number): Promise<BatchResult> {
  return ctx.db.transaction(async (tx) => {
    await lockUser(tx, ctx.userId)
    const qs = rowsOf<{
      id: string
      quiz_id: string
      module_id: string | null
      kind: QuestionKind
      prompt: string
      options: string[] | null
      correct_index: number | null
      reference_answer: string | null
      explanation: string | null
      sort_order: number
    }>(
      await tx.execute(sql`
        SELECT q.id, q.quiz_id, z.module_id, q.kind, q.prompt, q.options, q.correct_index,
               q.reference_answer, q.explanation, q.sort_order
        FROM question q JOIN quiz z ON z.id = q.quiz_id
        WHERE z.user_id = ${ctx.userId}
          AND NOT EXISTS (SELECT 1 FROM item i WHERE i.legacy_ref = 'question:' || q.id)
        ORDER BY q.id
        LIMIT ${ctx.batchSize}
        FOR SHARE OF q`)
    )
    if (qs.length === 0) return { seen: 0, created: 0, existing: 0 }
    const refs = qs.map((q) => legacyRef("question", q.id))
    const inserted = await tx
      .insert(knowledgeElement)
      .values(
        qs.map((q) => ({
          userId: ctx.userId,
          moduleId: q.module_id,
          type: "fact" as const,
          title: truncate(q.prompt) || "—",
          statement: questionStatement(q),
          status: "ready" as const,
          origin: "legacy" as const,
          legacyRef: legacyRef("question", q.id),
        }))
      )
      .onConflictDoNothing()
      .returning({ id: knowledgeElement.id })
    await tx
      .insert(item)
      .values(
        qs.map((q) => ({
          userId: ctx.userId,
          moduleId: q.module_id,
          quizId: q.quiz_id,
          kind: "question" as const,
          payload: legacyQuestionPayload({
            id: q.id,
            kind: q.kind,
            prompt: q.prompt,
            options: q.options,
            correctIndex: q.correct_index,
            referenceAnswer: q.reference_answer,
            explanation: q.explanation,
          }),
          status: "ready" as const,
          origin: "legacy" as const,
          sortOrder: q.sort_order,
          legacyRef: legacyRef("question", q.id),
        }))
      )
      .onConflictDoNothing()
    const [els, its] = await Promise.all([
      tx.select({ id: knowledgeElement.id, ref: knowledgeElement.legacyRef }).from(knowledgeElement).where(inArray(knowledgeElement.legacyRef, refs)),
      tx.select({ id: item.id, ref: item.legacyRef }).from(item).where(inArray(item.legacyRef, refs)),
    ])
    const el = new Map(els.map((e) => [e.ref!, e.id]))
    await tx
      .insert(itemElement)
      .values(its.map((i) => ({ itemId: i.id, knowledgeElementId: el.get(i.ref!)! })))
      .onConflictDoNothing()
    const [c] = rowsOf<{ items: number; links: number }>(
      await tx.execute(sql`
        SELECT count(DISTINCT i.id)::int AS items, count(DISTINCT ie.id)::int AS links
        FROM item i LEFT JOIN item_element ie ON ie.item_id = i.id
        WHERE i.legacy_ref IN (${sql.join(refs.map((r) => sql`${r}`), sql`, `)})`)
    )
    if (!c || c.items !== qs.length || c.links !== qs.length || els.length !== qs.length) {
      throw new MigrationMismatchError("questions", `expected ${qs.length} items/links/elements, got ${JSON.stringify(c)}`)
    }
    await ctx.beforeCommit?.("questions", batchNo, tx)
    return { seen: qs.length, created: inserted.length, existing: qs.length - inserted.length }
  })
}

/**
 * Step 3: review_log → attempt (history only; the memory state was copied in
 * step 1 and is not replayed). Rating preserved, score 1/1 for rating ≥ 2
 * else 0/1, attempted_at = reviewed_at, key review_log:<id>. Fields 1.x never
 * recorded (duration, confidence, answer text) stay null. Logs whose card is
 * not migrated yet wait for the next batch/run.
 */
export async function migrateReviewBatch(ctx: StepContext, batchNo: number): Promise<BatchResult> {
  return ctx.db.transaction(async (tx) => {
    await lockUser(tx, ctx.userId)
    const rows = rowsOf<{ id: string; rating: number; reviewed_at: Date; item_id: string; module_id: string | null; ke: string }>(
      await tx.execute(sql`
        SELECT r.id, r.rating, r.reviewed_at, i.id AS item_id, i.module_id, ie.knowledge_element_id AS ke
        FROM review_log r
        JOIN item i ON i.legacy_ref = 'flashcard:' || r.card_id AND i.user_id = r.user_id
        JOIN item_element ie ON ie.item_id = i.id
        WHERE r.user_id = ${ctx.userId}
          AND NOT EXISTS (SELECT 1 FROM attempt a WHERE a.user_id = r.user_id AND a.idempotency_key = 'review_log:' || r.id)
        ORDER BY r.id
        LIMIT ${ctx.batchSize}`)
    )
    if (rows.length === 0) return { seen: 0, created: 0, existing: 0 }
    const inserted = await tx
      .insert(attempt)
      .values(
        rows.map((r) => ({
          userId: ctx.userId,
          moduleId: r.module_id,
          ownerType: "item" as const,
          ownerId: r.item_id,
          knowledgeElementId: r.ke,
          answer: { rating: r.rating },
          score: r.rating >= 2 ? 1 : 0,
          maxScore: 1,
          rating: r.rating,
          gradedAt: new Date(r.reviewed_at),
          idempotencyKey: legacyRef("review_log", r.id),
          attemptedAt: new Date(r.reviewed_at),
        }))
      )
      .onConflictDoNothing()
      .returning({ id: attempt.id })
    const keys = rows.map((r) => legacyRef("review_log", r.id))
    const [v] = rowsOf<{ n: number; ratings: number }>(
      await tx.execute(sql`
        SELECT count(*)::int AS n, coalesce(sum(rating), 0)::int AS ratings FROM attempt
        WHERE user_id = ${ctx.userId} AND idempotency_key IN (${sql.join(keys.map((k) => sql`${k}`), sql`, `)})`)
    )
    const expected = rows.reduce((s, r) => s + r.rating, 0)
    if (!v || v.n !== rows.length || v.ratings !== expected) {
      throw new MigrationMismatchError("reviews", `expected ${rows.length} attempts / rating sum ${expected}, got ${JSON.stringify(v)}`)
    }
    await ctx.beforeCommit?.("reviews", batchNo, tx)
    return { seen: rows.length, created: inserted.length, existing: rows.length - inserted.length }
  })
}

/**
 * 1.x stored `correct = false` and no feedback for free-text answers it could
 * not grade (no AI): those, and `correct IS NULL`, become ungraded attempts
 * (score null). Multiple choice and AI-graded free text are 1/0.
 */
export function legacyAnswerScore(a: { kind: QuestionKind; correct: boolean | null; feedback: string | null }): number | null {
  if (a.correct == null) return null
  if (a.correct) return 1
  if (a.kind === "free_text" && a.feedback == null) return null
  return 0
}

/** Step 4: answer_log → attempt (score from `correct`, rating null: 1.x quizzes did not schedule). */
export async function migrateAnswerBatch(ctx: StepContext, batchNo: number): Promise<BatchResult> {
  return ctx.db.transaction(async (tx) => {
    await lockUser(tx, ctx.userId)
    const rows = rowsOf<{
      id: string
      answer: string
      correct: boolean | null
      feedback: string | null
      kind: QuestionKind
      started_at: Date
      item_id: string
      module_id: string | null
      ke: string
    }>(
      await tx.execute(sql`
        SELECT al.id, al.answer, al.correct, al.feedback, q.kind, qa.started_at,
               i.id AS item_id, i.module_id, ie.knowledge_element_id AS ke
        FROM answer_log al
        JOIN quiz_attempt qa ON qa.id = al.attempt_id
        JOIN question q ON q.id = al.question_id
        JOIN item i ON i.legacy_ref = 'question:' || al.question_id AND i.user_id = qa.user_id
        JOIN item_element ie ON ie.item_id = i.id
        WHERE qa.user_id = ${ctx.userId}
          AND NOT EXISTS (SELECT 1 FROM attempt a WHERE a.user_id = qa.user_id AND a.idempotency_key = 'answer_log:' || al.id)
        ORDER BY al.id
        LIMIT ${ctx.batchSize}`)
    )
    if (rows.length === 0) return { seen: 0, created: 0, existing: 0 }
    const inserted = await tx
      .insert(attempt)
      .values(
        rows.map((r) => {
          const score = legacyAnswerScore(r)
          return {
            userId: ctx.userId,
            moduleId: r.module_id,
            ownerType: "item" as const,
            ownerId: r.item_id,
            knowledgeElementId: r.ke,
            answer: { text: r.answer },
            score,
            maxScore: 1,
            rating: null,
            gradedAt: score == null ? null : new Date(r.started_at),
            idempotencyKey: legacyRef("answer_log", r.id),
            attemptedAt: new Date(r.started_at),
          }
        })
      )
      .onConflictDoNothing()
      .returning({ id: attempt.id })
    const keys = rows.map((r) => legacyRef("answer_log", r.id))
    const [v] = rowsOf<{ n: number; ones: number }>(
      await tx.execute(sql`
        SELECT count(*)::int AS n, count(*) FILTER (WHERE score = 1)::int AS ones FROM attempt
        WHERE user_id = ${ctx.userId} AND idempotency_key IN (${sql.join(keys.map((k) => sql`${k}`), sql`, `)})`)
    )
    const ones = rows.filter((r) => legacyAnswerScore(r) === 1).length
    if (!v || v.n !== rows.length || v.ones !== ones) {
      throw new MigrationMismatchError("answers", `expected ${rows.length} attempts / ${ones} correct, got ${JSON.stringify(v)}`)
    }
    await ctx.beforeCommit?.("answers", batchNo, tx)
    return { seen: rows.length, created: inserted.length, existing: rows.length - inserted.length }
  })
}

/** Step 5: module_goal.format from the goal type where unambiguous (the one 1.x field written). */
export async function migrateExams(ctx: StepContext): Promise<BatchResult> {
  return ctx.db.transaction(async (tx) => {
    const goals = rowsOf<{ id: string; type: GoalType }>(
      await tx.execute(sql`
        SELECT g.id, g.type FROM module_goal g
        JOIN module m ON m.id = g.module_id
        JOIN semester s ON s.id = m.semester_id
        JOIN degree_program p ON p.id = s.program_id
        WHERE p.user_id = ${ctx.userId} AND g.format IS NULL
        FOR UPDATE OF g`)
    )
    let created = 0
    for (const g of goals) {
      const format = examFormatFromGoalType(g.type)
      if (!format) continue
      await tx.update(moduleGoal).set({ format }).where(and(eq(moduleGoal.id, g.id), sql`${moduleGoal.format} IS NULL`))
      created++
    }
    return { seen: goals.length, created, existing: 0 }
  })
}

/**
 * Step 6 (re-runs during the transition): 1.x screens still edit and delete
 * cards and questions. Refresh the payload of migrated cards whose text
 * changed, and retire (never delete) items and elements whose 1.x row is
 * gone; memory states and attempts stay as history.
 */
export async function reconcile(ctx: StepContext): Promise<BatchResult> {
  return ctx.db.transaction(async (tx) => {
    await lockUser(tx, ctx.userId)
    const refreshed = rowsOf<{ id: string; ref: string; front: string; back: string }>(
      await tx.execute(sql`
        UPDATE item i SET payload = jsonb_build_object('front', f.front, 'back', f.back), updated_at = now()
        FROM flashcard f
        WHERE i.user_id = ${ctx.userId} AND i.legacy_ref = 'flashcard:' || f.id
          AND (i.payload->>'front' IS DISTINCT FROM f.front OR i.payload->>'back' IS DISTINCT FROM f.back)
        RETURNING i.id, i.legacy_ref AS ref, f.front, f.back`)
    )
    for (const r of refreshed) {
      await tx
        .update(knowledgeElement)
        .set({ title: truncate(r.front) || "—", statement: r.back })
        .where(and(eq(knowledgeElement.legacyRef, r.ref), eq(knowledgeElement.userId, ctx.userId)))
    }
    const retired = rowsOf<{ id: string }>(
      await tx.execute(sql`
        UPDATE item i SET status = 'retired', updated_at = now()
        WHERE i.user_id = ${ctx.userId} AND i.status <> 'retired'
          AND ((i.legacy_ref LIKE 'flashcard:%' AND NOT EXISTS (SELECT 1 FROM flashcard f WHERE f.id = substr(i.legacy_ref, 11)))
            OR (i.legacy_ref LIKE 'question:%' AND NOT EXISTS (SELECT 1 FROM question q WHERE q.id = substr(i.legacy_ref, 10))))
        RETURNING i.id`)
    )
    await tx.execute(sql`
      UPDATE knowledge_element ke SET status = 'retired', updated_at = now()
      WHERE ke.user_id = ${ctx.userId} AND ke.status <> 'retired' AND ke.origin = 'legacy'
        AND ((ke.legacy_ref LIKE 'flashcard:%' AND NOT EXISTS (SELECT 1 FROM flashcard f WHERE f.id = substr(ke.legacy_ref, 11)))
          OR (ke.legacy_ref LIKE 'question:%' AND NOT EXISTS (SELECT 1 FROM question q WHERE q.id = substr(ke.legacy_ref, 10))))`)
    return { seen: refreshed.length + retired.length, created: refreshed.length + retired.length, existing: 0 }
  })
}

export type Totals = Record<string, { legacy: number; migrated: number }>

/**
 * Final verification for the user: every legacy row has its counterpart and
 * every migrated card's FSRS state equals its memory state.
 */
export async function verifyTotals(database: typeof appDb, userId: string): Promise<{ totals: Totals; fsrsMismatches: number }> {
  const [t] = rowsOf<{
    cards: number
    card_items: number
    questions: number
    question_items: number
    reviews: number
    review_attempts: number
    answers: number
    answer_attempts: number
    fsrs_mismatches: number
  }>(
    await database.execute(sql`
      SELECT
        (SELECT count(*) FROM flashcard f JOIN deck d ON d.id = f.deck_id WHERE d.user_id = ${userId})::int AS cards,
        (SELECT count(*) FROM flashcard f JOIN deck d ON d.id = f.deck_id
           WHERE d.user_id = ${userId} AND EXISTS (SELECT 1 FROM item i WHERE i.legacy_ref = 'flashcard:' || f.id))::int AS card_items,
        (SELECT count(*) FROM question q JOIN quiz z ON z.id = q.quiz_id WHERE z.user_id = ${userId})::int AS questions,
        (SELECT count(*) FROM question q JOIN quiz z ON z.id = q.quiz_id
           WHERE z.user_id = ${userId} AND EXISTS (SELECT 1 FROM item i WHERE i.legacy_ref = 'question:' || q.id))::int AS question_items,
        (SELECT count(*) FROM review_log r WHERE r.user_id = ${userId})::int AS reviews,
        (SELECT count(*) FROM review_log r WHERE r.user_id = ${userId}
           AND EXISTS (SELECT 1 FROM attempt a WHERE a.user_id = r.user_id AND a.idempotency_key = 'review_log:' || r.id))::int AS review_attempts,
        (SELECT count(*) FROM answer_log al JOIN quiz_attempt qa ON qa.id = al.attempt_id WHERE qa.user_id = ${userId})::int AS answers,
        (SELECT count(*) FROM answer_log al JOIN quiz_attempt qa ON qa.id = al.attempt_id WHERE qa.user_id = ${userId}
           AND EXISTS (SELECT 1 FROM attempt a WHERE a.user_id = qa.user_id AND a.idempotency_key = 'answer_log:' || al.id))::int AS answer_attempts,
        (SELECT count(*) FROM flashcard f
           JOIN deck d ON d.id = f.deck_id
           JOIN item i ON i.legacy_ref = 'flashcard:' || f.id
           JOIN item_element ie ON ie.item_id = i.id
           JOIN memory_state ms ON ms.knowledge_element_id = ie.knowledge_element_id AND ms.user_id = d.user_id
           WHERE d.user_id = ${userId}
             AND ${sql.raw(FSRS_TEXT("f"))} IS DISTINCT FROM ${sql.raw(FSRS_TEXT("ms"))})::int AS fsrs_mismatches
    `)
  )
  return {
    totals: {
      cards: { legacy: t!.cards, migrated: t!.card_items },
      questions: { legacy: t!.questions, migrated: t!.question_items },
      reviews: { legacy: t!.reviews, migrated: t!.review_attempts },
      answers: { legacy: t!.answers, migrated: t!.answer_attempts },
    },
    fsrsMismatches: t!.fsrs_mismatches,
  }
}

/** What a run would create, without writing anything (dry run). */
export async function plannedCounts(database: typeof appDb, userId: string): Promise<Record<string, number>> {
  const [t] = rowsOf<Record<string, number>>(
    await database.execute(sql`
      SELECT
        (SELECT count(*) FROM flashcard f JOIN deck d ON d.id = f.deck_id
           WHERE d.user_id = ${userId} AND NOT EXISTS (SELECT 1 FROM item i WHERE i.legacy_ref = 'flashcard:' || f.id))::int AS cards,
        (SELECT count(*) FROM question q JOIN quiz z ON z.id = q.quiz_id
           WHERE z.user_id = ${userId} AND NOT EXISTS (SELECT 1 FROM item i WHERE i.legacy_ref = 'question:' || q.id))::int AS questions,
        (SELECT count(*) FROM review_log r WHERE r.user_id = ${userId}
           AND NOT EXISTS (SELECT 1 FROM attempt a WHERE a.user_id = r.user_id AND a.idempotency_key = 'review_log:' || r.id))::int AS reviews,
        (SELECT count(*) FROM answer_log al JOIN quiz_attempt qa ON qa.id = al.attempt_id WHERE qa.user_id = ${userId}
           AND NOT EXISTS (SELECT 1 FROM attempt a WHERE a.user_id = qa.user_id AND a.idempotency_key = 'answer_log:' || al.id))::int AS answers,
        (SELECT count(*) FROM module_goal g JOIN module m ON m.id = g.module_id JOIN semester s ON s.id = m.semester_id
           JOIN degree_program p ON p.id = s.program_id
           WHERE p.user_id = ${userId} AND g.format IS NULL AND g.type IN ('oral_exam', 'term_paper'))::int AS exams
    `)
  )
  return t!
}
