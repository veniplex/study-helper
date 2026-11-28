/**
 * The 1.x → 2.0 data migration against a genuine 1.x dataset.
 *
 * Needs a database created the honest way (destructive for that database):
 *  1. fresh pgvector/pgvector:pg17 container; start the released image
 *     ghcr.io/veniplex/study-helper:1.2.4 once against it with
 *     SEED_TEST_DATA=true (genuine 1.x schema + seed), then stop it;
 *  2. load the extra 1.x rows of `buildLegacyFixtureSql` (legacy-fixture.ts:
 *     ~1,400 cards in every FSRS state with their review logs, decks with and
 *     without module, a mistakes deck, an Anki import, MC + free-text quizzes
 *     with attempts) with psql;
 *  3. apply the rework migrations: `node scripts/migrate.mjs`;
 *  4. RUN_DB_TESTS=1 RUN_MIGRATION_DB_TESTS=1 DATABASE_URL=… npx vitest run src/lib/migrate-v2/migration.db.test.ts
 * The tests run in order and build on each other.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"
import { eq, sql } from "drizzle-orm"
import { FIXTURE_IDS, FIXTURE_USER_ID } from "./legacy-fixture"

vi.mock("server-only", () => ({}))

const RUN = process.env.RUN_DB_TESTS === "1" && process.env.RUN_MIGRATION_DB_TESTS === "1"
const U = FIXTURE_USER_ID
const TZ = "Europe/Berlin"

describe.skipIf(!RUN)("1.x → 2.0 data migration (DB, genuine 1.x dataset)", { timeout: 300_000 }, () => {
  let db: typeof import("@/db").db
  let s: typeof import("@/db/schema")
  let mig: typeof import("./run")
  let stats: typeof import("@/lib/practice/stats")
  let today: typeof import("@/lib/practice/today-server")
  let bridge: typeof import("@/lib/practice/legacy-bridge")

  const one = async <T,>(q: ReturnType<typeof sql>) => ((await db.execute(q)) as unknown as T[])[0]!
  const n = async (q: ReturnType<typeof sql>) => (await one<{ n: number }>(q)).n

  /** 1.x truth: activity per local day straight from review_log + answer_log. */
  const legacyActivity = async () =>
    (await db.execute(sql`
      SELECT day, sum(r)::int AS reviews, sum(a)::int AS answers FROM (
        SELECT to_char((reviewed_at AT TIME ZONE ${TZ})::date, 'YYYY-MM-DD') AS day, 1 AS r, 0 AS a FROM review_log WHERE user_id = ${U}
        UNION ALL
        SELECT to_char((qa.started_at AT TIME ZONE ${TZ})::date, 'YYYY-MM-DD'), 0, 1
        FROM answer_log al JOIN quiz_attempt qa ON qa.id = al.attempt_id WHERE qa.user_id = ${U}
      ) x GROUP BY day ORDER BY day`)) as unknown as { day: string; reviews: number; answers: number }[]
  const activity = async () =>
    (await stats.getDailyActivity(U, { from: new Date(0), timeZone: TZ })).map(({ day, reviews, answers }) => ({ day, reviews, answers }))
  /** 1.x due semantics: flashcard.due ≤ now. */
  const legacyDueNow = (now: Date) =>
    n(sql`SELECT count(*)::int AS n FROM flashcard f JOIN deck d ON d.id = f.deck_id WHERE d.user_id = ${U} AND f.due <= ${now.toISOString()}::timestamptz`)
  const fsrsDiffs = () =>
    n(sql`
      SELECT count(*)::int AS n FROM flashcard f
      JOIN deck d ON d.id = f.deck_id
      JOIN item i ON i.legacy_ref = 'flashcard:' || f.id
      JOIN item_element ie ON ie.item_id = i.id
      JOIN memory_state ms ON ms.knowledge_element_id = ie.knowledge_element_id AND ms.user_id = d.user_id
      WHERE (f.due, f.stability, f.difficulty, f.elapsed_days, f.scheduled_days, f.learning_steps, f.reps, f.lapses, f.state, f.last_review)
        IS DISTINCT FROM (ms.due, ms.stability, ms.difficulty, ms.elapsed_days, ms.scheduled_days, ms.learning_steps, ms.reps, ms.lapses, ms.state, ms.last_review)`)
  const snapshot = async () =>
    one<Record<string, string | number>>(sql`
      SELECT
        (SELECT count(*) FROM knowledge_element)::int AS elements,
        (SELECT count(*) FROM item)::int AS items,
        (SELECT count(*) FROM item_element)::int AS links,
        (SELECT count(*) FROM memory_state)::int AS states,
        (SELECT count(*) FROM attempt)::int AS attempts,
        (SELECT md5(string_agg(concat_ws('|', user_id, knowledge_element_id, due, stability, difficulty, reps, lapses, state, last_review, last_rating), ',' ORDER BY user_id, knowledge_element_id)) FROM memory_state) AS ms_sum,
        (SELECT md5(string_agg(concat_ws('|', user_id, idempotency_key, owner_id, score, rating, attempted_at), ',' ORDER BY user_id, idempotency_key)) FROM attempt) AS at_sum,
        (SELECT md5(string_agg(concat_ws('|', id, due, stability, reps, state, last_review), ',' ORDER BY id)) FROM flashcard) AS fc_sum`)

  let fixture: { cards: number; reviews: number; questions: number; answers: number; ungradedAnswers: number }
  let due0: number
  const t0 = new Date()

  beforeAll(async () => {
    db = (await import("@/db")).db
    s = await import("@/db/schema")
    mig = await import("./run")
    stats = await import("@/lib/practice/stats")
    today = await import("@/lib/practice/today-server")
    bridge = await import("@/lib/practice/legacy-bridge")
    fixture = await one(sql`
      SELECT
        (SELECT count(*) FROM flashcard f JOIN deck d ON d.id = f.deck_id WHERE d.user_id = ${U})::int AS cards,
        (SELECT count(*) FROM review_log WHERE user_id = ${U})::int AS reviews,
        (SELECT count(*) FROM question q JOIN quiz z ON z.id = q.quiz_id WHERE z.user_id = ${U})::int AS questions,
        (SELECT count(*) FROM answer_log al JOIN quiz_attempt qa ON qa.id = al.attempt_id WHERE qa.user_id = ${U})::int AS answers,
        (SELECT count(*) FROM answer_log al JOIN quiz_attempt qa ON qa.id = al.attempt_id JOIN question q ON q.id = al.question_id
           WHERE qa.user_id = ${U} AND (al.correct IS NULL OR (q.kind = 'free_text' AND al.correct = false AND al.feedback IS NULL)))::int AS ungraded_answers`)
    fixture.ungradedAnswers = (fixture as unknown as { ungraded_answers: number }).ungraded_answers
    due0 = await legacyDueNow(t0)
    expect(await n(sql`SELECT count(*)::int AS n FROM item`)).toBe(0) // untouched 1.x data
  })

  afterAll(async () => {
    // nothing to clean: the database is a throwaway restore
  })

  it("has a realistic 1.x dataset (every FSRS state, long logs)", async () => {
    const states = (await db.execute(sql`
      SELECT f.state, count(*)::int AS n FROM flashcard f JOIN deck d ON d.id = f.deck_id WHERE d.user_id = ${U} GROUP BY 1 ORDER BY 1`)) as unknown as { state: number; n: number }[]
    expect(states.map((r) => r.state)).toEqual([0, 1, 2, 3])
    expect(states.every((r) => r.n >= 10)).toBe(true)
    expect(fixture.cards).toBeGreaterThan(1000)
    expect(fixture.reviews).toBeGreaterThan(5000)
    expect(await n(sql`SELECT max(c)::int AS n FROM (SELECT count(*) AS c FROM review_log WHERE user_id = ${U} GROUP BY card_id) x`)).toBeGreaterThanOrEqual(20)
  })

  it("dry run reports what it would create and creates nothing", async () => {
    const before = await snapshot()
    const r = await mig.runV2Migration({ userId: U, dryRun: true })
    expect(r).toEqual({
      dryRun: true,
      userId: U,
      wouldCreate: { cards: fixture.cards, questions: fixture.questions, reviews: fixture.reviews, answers: fixture.answers, exams: 1 },
    })
    expect(await snapshot()).toEqual(before)
    expect(await n(sql`SELECT count(*)::int AS n FROM v2_migration`)).toBe(0)
    expect(await n(sql`SELECT count(*)::int AS n FROM module_goal WHERE format IS NOT NULL`)).toBe(0)
  })

  it("a run killed mid-batch rolls that batch back and leaves consistent, partial data", async () => {
    await expect(
      mig.runV2Migration({
        userId: U,
        batchSize: 200,
        beforeCommit: (step, batchNo) => {
          if (step === "cards" && batchNo === 3) throw new Error("killed")
        },
      })
    ).rejects.toThrow("killed")
    const st = await mig.getV2MigrationStatus(U)
    expect(st.status).toBe("failed")
    expect(st.progress?.steps.cards).toMatchObject({ batches: 2, created: 400 })
    expect(st.pending.cards).toBe(fixture.cards - 400)
    expect(await n(sql`SELECT count(*)::int AS n FROM item WHERE user_id = ${U}`)).toBe(400)
    expect(await n(sql`SELECT count(*)::int AS n FROM knowledge_element WHERE user_id = ${U}`)).toBe(400)
    expect(await n(sql`SELECT count(*)::int AS n FROM memory_state WHERE user_id = ${U}`)).toBe(400)
    expect(await fsrsDiffs()).toBe(0)
    // Kill a second time, inside the review history step.
    await expect(
      mig.runV2Migration({
        userId: U,
        batchSize: 200,
        beforeCommit: (step, batchNo) => {
          if (step === "reviews" && batchNo === 4) throw new Error("killed again")
        },
      })
    ).rejects.toThrow("killed again")
    expect(await n(sql`SELECT count(*)::int AS n FROM item WHERE user_id = ${U} AND kind = 'card'`)).toBe(fixture.cards)
    expect(await n(sql`SELECT count(*)::int AS n FROM attempt WHERE user_id = ${U} AND idempotency_key LIKE 'review_log:%'`)).toBe(600)
  })

  it("stats and due counts are continuous mid-migration (no overlap, nothing dropped)", async () => {
    expect(await activity()).toEqual(await legacyActivity())
    const due = await stats.getDueCounts(U, { now: t0 })
    expect(due.dueNow).toBe(due0)
    const q = await today.getTodayQueue(U, { now: t0 })
    const legacyToday = await n(sql`
      SELECT count(*)::int AS n FROM flashcard f JOIN deck d ON d.id = f.deck_id
      WHERE d.user_id = ${U} AND f.due < ${(await import("@/lib/practice/day")).localDayWindow(null, t0).end.toISOString()}::timestamptz`)
    expect(q.totals.reviews + q.totals.legacyCards).toBe(legacyToday)
    expect(q.totals.legacyCards).toBe(0) // all cards are items by now; only history was pending
  })

  it("resumes to completion while the learner reviews cards through the dual-write path", async () => {
    // Make sure some cards are still unmigrated for the concurrent-review scenario.
    const extra = await db.insert(s.flashcard).values(
      Array.from({ length: 300 }, (_, i) => ({ id: `k2-late-${String(i).padStart(3, "0")}`, deckId: FIXTURE_IDS.deckModule, front: `Spät ${i}`, back: "b" }))
    ).returning({ id: s.flashcard.id })
    expect(extra).toHaveLength(300)
    const pendingReviews: Promise<unknown>[] = []
    const reviewedDuring: string[] = []
    const reviewedUnmigrated: string[] = []
    await mig.runV2Migration({
      userId: U,
      batchSize: 100,
      beforeCommit: async (step, batchNo, tx) => {
        if (step !== "cards" || batchNo !== 1) return
        // A card in THIS batch: locked FOR SHARE, the review waits for COMMIT
        // and then finds the item → dual-write.
        const [inBatch] = (await tx.execute(sql`
          SELECT substr(legacy_ref, 11) AS id FROM item WHERE legacy_ref LIKE 'flashcard:k2-late-%' ORDER BY legacy_ref LIMIT 1`)) as unknown as { id: string }[]
        reviewedDuring.push(inBatch!.id)
        pendingReviews.push(bridge.reviewLegacyCard({ userId: U, cardId: inBatch!.id, rating: 3 }))
        // A card of a later batch: reviewed through the 1.x path right now.
        const late = "k2-late-299"
        reviewedUnmigrated.push(late)
        await bridge.reviewLegacyCard({ userId: U, cardId: late, rating: 1 })
      },
    })
    const results = (await Promise.all(pendingReviews)) as { migrated: boolean }[]
    expect(results[0]!.migrated).toBe(true)
    const st = await mig.getV2MigrationStatus(U)
    expect(st.status).toBe("completed")
    expect(st.pending).toEqual({ cards: 0, questions: 0, reviews: 0, answers: 0, exams: 0 })
    expect(st.progress?.summary?.cards).toEqual({ legacy: fixture.cards + 300, migrated: fixture.cards + 300 })
    expect(await fsrsDiffs()).toBe(0)
    for (const id of [...reviewedDuring, ...reviewedUnmigrated]) {
      expect(await n(sql`SELECT reps::int AS n FROM flashcard WHERE id = ${id}`)).toBe(1)
      expect(await n(sql`SELECT count(*)::int AS n FROM attempt a JOIN item i ON i.id = a.owner_id WHERE i.legacy_ref = 'flashcard:' || ${id}`)).toBe(1)
    }
    // The dual-written review and the migrated one share the review_log key: no duplicate.
    expect(
      await n(sql`SELECT count(*)::int AS n FROM (SELECT idempotency_key FROM attempt GROUP BY user_id, idempotency_key HAVING count(*) > 1) x`)
    ).toBe(0)
  })

  it("copies every card's FSRS state field by field, keeps groupings, origins and history", async () => {
    const cards = fixture.cards + 300
    expect(await fsrsDiffs()).toBe(0)
    expect(await n(sql`SELECT count(*)::int AS n FROM item WHERE user_id = ${U} AND kind = 'card'`)).toBe(cards)
    expect(await n(sql`SELECT count(*)::int AS n FROM item WHERE user_id = ${U} AND kind = 'question'`)).toBe(fixture.questions)
    expect(await n(sql`SELECT count(*)::int AS n FROM knowledge_element WHERE user_id = ${U} AND origin = 'legacy' AND type = 'fact' AND status = 'ready'`)).toBe(cards + fixture.questions)
    expect(await n(sql`SELECT count(*)::int AS n FROM source_ref WHERE user_id = ${U}`)).toBe(0)
    expect(await n(sql`SELECT count(*)::int AS n FROM memory_state WHERE user_id = ${U}`)).toBe(cards) // questions start as new: no state
    // deck grouping and the module-less deck
    expect(await n(sql`SELECT count(*)::int AS n FROM item i JOIN flashcard f ON 'flashcard:' || f.id = i.legacy_ref WHERE i.deck_id IS DISTINCT FROM f.deck_id`)).toBe(0)
    expect(await n(sql`SELECT count(*)::int AS n FROM item WHERE deck_id = ${FIXTURE_IDS.deckNoModule} AND module_id IS NULL`)).toBe(400)
    expect(await n(sql`SELECT count(*)::int AS n FROM item WHERE deck_id = ${FIXTURE_IDS.deckMistakes}`)).toBe(30)
    // quiz grouping and order
    expect(await n(sql`SELECT count(*)::int AS n FROM item i JOIN question q ON 'question:' || q.id = i.legacy_ref WHERE i.quiz_id <> q.quiz_id OR i.sort_order <> q.sort_order`)).toBe(0)
    // Anki import recognised from its audit entry, nothing else
    expect(await n(sql`SELECT count(*)::int AS n FROM item WHERE origin = 'anki'`)).toBe(250)
    expect(await n(sql`SELECT count(*)::int AS n FROM item WHERE origin = 'anki' AND deck_id <> ${FIXTURE_IDS.deckAnki}`)).toBe(0)
    // last_rating = newest review
    expect(
      await n(sql`
        SELECT count(*)::int AS n FROM flashcard f
        JOIN item i ON i.legacy_ref = 'flashcard:' || f.id JOIN item_element ie ON ie.item_id = i.id
        JOIN memory_state ms ON ms.knowledge_element_id = ie.knowledge_element_id
        LEFT JOIN LATERAL (SELECT rating FROM review_log r WHERE r.card_id = f.id ORDER BY reviewed_at DESC, id DESC LIMIT 1) nr ON true
        WHERE ms.last_rating IS DISTINCT FROM nr.rating`)
    ).toBe(0)
    // review history: rating, time and score preserved; 1.x-unknown fields null
    expect(
      await n(sql`
        SELECT count(*)::int AS n FROM review_log r
        JOIN attempt a ON a.user_id = r.user_id AND a.idempotency_key = 'review_log:' || r.id
        WHERE a.rating <> r.rating OR a.attempted_at <> r.reviewed_at OR a.score <> CASE WHEN r.rating >= 2 THEN 1 ELSE 0 END
           OR a.duration_ms IS NOT NULL OR a.confidence IS NOT NULL`)
    ).toBe(0)
    // quiz history: 0/1, ungraded free text stays ungraded, no schedule effect
    expect(await n(sql`SELECT count(*)::int AS n FROM attempt WHERE user_id = ${U} AND idempotency_key LIKE 'answer_log:%'`)).toBe(fixture.answers)
    expect(await n(sql`SELECT count(*)::int AS n FROM attempt WHERE user_id = ${U} AND idempotency_key LIKE 'answer_log:%' AND score IS NULL`)).toBe(fixture.ungradedAnswers)
    expect(await n(sql`SELECT count(*)::int AS n FROM attempt WHERE user_id = ${U} AND idempotency_key LIKE 'answer_log:%' AND rating IS NOT NULL`)).toBe(0)
    // exam formats: oral_exam → oral, plain exam stays null
    const goals = (await db.execute(sql`SELECT id, format FROM module_goal WHERE id IN (${FIXTURE_IDS.goalExam}, ${FIXTURE_IDS.goalOral}) ORDER BY id`)) as unknown as { id: string; format: string | null }[]
    expect(goals).toEqual([
      { id: FIXTURE_IDS.goalExam, format: null },
      { id: FIXTURE_IDS.goalOral, format: "oral" },
    ])
    // stats continuity after the migration
    expect(await activity()).toEqual(await legacyActivity())
    expect((await stats.getDueCounts(U, { now: new Date() })).dueNow).toBe(await legacyDueNow(new Date()))
    expect((await today.getTodayQueue(U)).totals.legacyCards).toBe(0)
  })

  it("running it again changes nothing", async () => {
    const before = await snapshot()
    const r = await mig.runV2Migration({ userId: U, batchSize: 100 })
    expect(r.dryRun).toBe(false)
    if (!r.dryRun) {
      expect(r.status).toBe("completed")
      for (const step of ["cards", "questions", "reviews", "answers"]) expect(r.progress.steps[step]?.created ?? 0).toBe(0)
    }
    expect(await snapshot()).toEqual(before)
    expect((await mig.getV2MigrationStatus(U)).runs).toBe(4)
  })

  it("migrates the seeded 1.2.4 users too", async () => {
    const users = (await db.execute(sql`SELECT id FROM "user" WHERE id <> ${U} ORDER BY id`)) as unknown as { id: string }[]
    for (const { id } of users) {
      const r = await mig.runV2Migration({ userId: id })
      expect(r.dryRun === false && r.status).toBe("completed")
    }
    expect(await fsrsDiffs()).toBe(0)
    expect(await n(sql`SELECT count(*)::int AS n FROM flashcard f WHERE NOT EXISTS (SELECT 1 FROM item i WHERE i.legacy_ref = 'flashcard:' || f.id)`)).toBe(0)
    expect(await n(sql`SELECT count(*)::int AS n FROM question q WHERE NOT EXISTS (SELECT 1 FROM item i WHERE i.legacy_ref = 'question:' || q.id)`)).toBe(0)
  })

  it("1.x edits and single deletes are reconciled by the next run (retired, never deleted)", async () => {
    const [card] = (await db.execute(sql`SELECT id FROM flashcard WHERE deck_id = ${FIXTURE_IDS.deckModule} ORDER BY id LIMIT 2`)) as unknown as { id: string }[]
    const [, gone] = (await db.execute(sql`SELECT id FROM flashcard WHERE deck_id = ${FIXTURE_IDS.deckModule} ORDER BY id LIMIT 2`)) as unknown as { id: string }[]
    await db.update(s.flashcard).set({ back: "edited back" }).where(eq(s.flashcard.id, card!.id))
    const goneState = await one<{ ke: string }>(sql`SELECT ie.knowledge_element_id AS ke FROM item i JOIN item_element ie ON ie.item_id = i.id WHERE i.legacy_ref = 'flashcard:' || ${gone!.id}`)
    await db.delete(s.flashcard).where(eq(s.flashcard.id, gone!.id))
    expect((await today.getTodayQueue(U)).groups.flatMap((g) => g.topics.flatMap((t) => t.entries)).some((e) => e.kind === "review" && e.knowledgeElementId === goneState.ke)).toBe(false)
    await mig.runV2Migration({ userId: U })
    expect(await one(sql`SELECT payload->>'back' AS back FROM item WHERE legacy_ref = 'flashcard:' || ${card!.id}`)).toEqual({ back: "edited back" })
    expect(await one(sql`SELECT statement FROM knowledge_element WHERE legacy_ref = 'flashcard:' || ${card!.id}`)).toEqual({ statement: "edited back" })
    expect(await one(sql`SELECT status FROM item WHERE legacy_ref = 'flashcard:' || ${gone!.id}`)).toEqual({ status: "retired" })
    expect(await n(sql`SELECT count(*)::int AS n FROM memory_state WHERE knowledge_element_id = ${goneState.ke}`)).toBe(1)
  })

  it("deleting a deck afterwards follows the documented cascade", async () => {
    const deckId = FIXTURE_IDS.deckNoModule
    const ke = (await db.execute(sql`SELECT ie.knowledge_element_id AS ke FROM item i JOIN item_element ie ON ie.item_id = i.id WHERE i.deck_id = ${deckId}`)) as unknown as { ke: string }[]
    const itemIds = (await db.execute(sql`SELECT id FROM item WHERE deck_id = ${deckId}`)) as unknown as { id: string }[]
    expect(ke).toHaveLength(400)
    const attemptsBefore = await n(sql`SELECT count(*)::int AS n FROM attempt WHERE owner_id IN (SELECT id FROM item WHERE deck_id = ${deckId})`)
    expect(attemptsBefore).toBeGreaterThan(0)
    await db.delete(s.deck).where(eq(s.deck.id, deckId))
    expect(await n(sql`SELECT count(*)::int AS n FROM item WHERE deck_id = ${deckId}`)).toBe(0)
    expect(await n(sql`SELECT count(*)::int AS n FROM item_element WHERE item_id IN (${sql.join(itemIds.map((i) => sql`${i.id}`), sql`, `)})`)).toBe(0)
    // elements, memory states and attempts remain (history belongs to the element and the user)
    const keList = sql.join(ke.map((k) => sql`${k.ke}`), sql`, `)
    expect(await n(sql`SELECT count(*)::int AS n FROM knowledge_element WHERE id IN (${keList})`)).toBe(400)
    expect(await n(sql`SELECT count(*)::int AS n FROM memory_state WHERE knowledge_element_id IN (${keList})`)).toBe(400)
    expect(await n(sql`SELECT count(*)::int AS n FROM attempt WHERE knowledge_element_id IN (${keList})`)).toBeGreaterThanOrEqual(attemptsBefore)
    // they have nothing to practise: not queued, not counted as due
    const q = await today.getTodayQueue(U)
    const keSet = new Set(ke.map((k) => k.ke))
    expect(q.groups.flatMap((g) => g.topics.flatMap((t) => t.entries)).some((e) => e.kind === "review" && keSet.has(e.knowledgeElementId))).toBe(false)
    expect((await stats.getDueCounts(U)).dueNow).toBe(await legacyDueNow(new Date()))
    // and a re-run does not resurrect anything
    const r = await mig.runV2Migration({ userId: U })
    expect(r.dryRun === false && r.status).toBe("completed")
    expect(await n(sql`SELECT count(*)::int AS n FROM item WHERE deck_id = ${deckId}`)).toBe(0)
  })

  it("stops with status mismatch when a card and its memory state disagree", async () => {
    const [victim] = (await db.execute(sql`
      SELECT ms.id, ms.stability FROM memory_state ms JOIN knowledge_element ke ON ke.id = ms.knowledge_element_id
      WHERE ke.user_id = ${U} AND ke.legacy_ref LIKE 'flashcard:%' AND ke.status = 'ready' AND ms.reps > 0 LIMIT 1`)) as unknown as { id: string; stability: number }[]
    await db.execute(sql`UPDATE memory_state SET stability = stability + 1 WHERE id = ${victim!.id}`)
    await expect(mig.runV2Migration({ userId: U })).rejects.toThrow(/differ from their memory_state/)
    const st = await mig.getV2MigrationStatus(U)
    expect(st.status).toBe("mismatch")
    expect(st.progress?.mismatch?.step).toBe("verify")
    await db.execute(sql`UPDATE memory_state SET stability = ${victim!.stability} WHERE id = ${victim!.id}`)
    const r = await mig.runV2Migration({ userId: U })
    expect(r.dryRun === false && r.status).toBe("completed")
  })

  it("leaves the 1.x tables intact apart from module_goal.format", async () => {
    expect(await n(sql`SELECT count(*)::int AS n FROM answer_log`)).toBeGreaterThanOrEqual(fixture.answers)
    const row = await db.select().from(s.v2Migration).where(eq(s.v2Migration.userId, U))
    expect(row[0]?.status).toBe("completed")
  })
})
