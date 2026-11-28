/**
 * DB tests of the practice model: idempotency, row locks under concurrency,
 * offline times, grading, units, readiness exclusion, the 1.x dual-write.
 * Skipped unless RUN_DB_TESTS=1 and DATABASE_URL point at a migrated Postgres:
 *   RUN_DB_TESTS=1 DATABASE_URL=postgres://study:study@localhost:5432/study \
 *     npx vitest run src/lib/practice/practice.db.test.ts
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"
import { and, eq, sql } from "drizzle-orm"

vi.mock("server-only", () => ({}))

const RUN = process.env.RUN_DB_TESTS === "1"
const DAY = 86_400_000

describe.skipIf(!RUN)("practice model (DB)", () => {
  let db: typeof import("@/db").db
  let s: typeof import("@/db/schema")
  let attempts: typeof import("./attempts")
  let grading: typeof import("./grading")
  let bridge: typeof import("./legacy-bridge")
  let readiness: typeof import("./readiness-server")
  const uid = "k2p-user"
  const mid = "k2p-module"

  async function element(id: string, extra: Partial<typeof import("@/db/schema").knowledgeElement.$inferInsert> = {}) {
    await db.insert(s.knowledgeElement).values({
      id,
      userId: uid,
      moduleId: mid,
      type: "fact",
      title: id,
      statement: id,
      status: "ready",
      origin: "manual",
      ...extra,
    })
  }
  async function cardItem(id: string, elementIds: string[]) {
    await db.insert(s.item).values({ id, userId: uid, moduleId: mid, kind: "card", payload: { front: "f", back: "b" }, status: "ready", origin: "manual" })
    await db.insert(s.itemElement).values(elementIds.map((ke) => ({ itemId: id, knowledgeElementId: ke })))
  }
  const memory = async (ke: string) =>
    (await db.select().from(s.memoryState).where(and(eq(s.memoryState.userId, uid), eq(s.memoryState.knowledgeElementId, ke))))[0]

  beforeAll(async () => {
    db = (await import("@/db")).db
    s = await import("@/db/schema")
    attempts = await import("./attempts")
    grading = await import("./grading")
    bridge = await import("./legacy-bridge")
    readiness = await import("./readiness-server")
    await db.delete(s.user).where(eq(s.user.id, uid))
    await db.insert(s.user).values({ id: uid, name: "K2P", email: "k2p@example.com", emailVerified: true })
    await db.insert(s.degreeProgram).values({ id: "k2p-prog", userId: uid, name: "P" })
    await db.insert(s.semester).values({ id: "k2p-sem", programId: "k2p-prog", name: "S" })
    await db.insert(s.studyModule).values({ id: mid, semesterId: "k2p-sem", name: "M" })
  })

  afterAll(async () => {
    await db.delete(s.user).where(eq(s.user.id, uid))
  })

  it("same idempotency key twice at the same time → one attempt, one schedule step", async () => {
    await element("k2p-e1")
    await cardItem("k2p-i1", ["k2p-e1"])
    const input = {
      userId: uid,
      ownerType: "item" as const,
      ownerId: "k2p-i1",
      answer: { rating: 3 },
      score: 1,
      maxScore: 1,
      learnerRating: 3 as const,
      attemptedAt: new Date(),
      idempotencyKey: "k2p-same",
    }
    const [a, b] = await Promise.all([attempts.recordAttempt(input), attempts.recordAttempt(input)])
    expect([a.replay, b.replay].sort()).toEqual([false, true])
    expect(a.attemptId).toBe(b.attemptId)
    const rows = await db.select().from(s.attempt).where(eq(s.attempt.idempotencyKey, "k2p-same"))
    expect(rows).toHaveLength(1)
    expect((await memory("k2p-e1"))!.reps).toBe(1)
    // a later replay still changes nothing
    const c = await attempts.recordAttempt(input)
    expect(c).toMatchObject({ replay: true, attemptId: a.attemptId, rating: 3 })
    expect((await memory("k2p-e1"))!.reps).toBe(1)
  })

  it("different keys on the same element concurrently → all applied, none lost", async () => {
    await element("k2p-e2")
    await cardItem("k2p-i2", ["k2p-e2"])
    const t = Date.now()
    const results = await Promise.all(
      Array.from({ length: 6 }, (_, i) =>
        attempts.recordAttempt({
          userId: uid,
          ownerType: "item",
          ownerId: "k2p-i2",
          answer: null,
          score: 1,
          maxScore: 1,
          learnerRating: 3,
          // identical times: every one must be applied, serialized by the row lock
          attemptedAt: new Date(t),
          idempotencyKey: `k2p-par-${i}`,
        })
      )
    )
    expect(results.every((r) => !r.replay && r.applied.length === 1)).toBe(true)
    const m = await memory("k2p-e2")
    expect(m!.reps).toBe(6)
    const applied = await db
      .select({ n: sql<number>`count(*)::int` })
      .from(s.attempt)
      .where(and(eq(s.attempt.ownerId, "k2p-i2"), sql`${s.attempt.rating} IS NOT NULL`))
    expect(applied[0]!.n).toBe(6)
  })

  it("offline replay schedules from attemptedAt; an older one is kept as history", async () => {
    await element("k2p-e3")
    await cardItem("k2p-i3", ["k2p-e3"])
    const then = new Date(Date.now() - 3 * DAY)
    const r = await attempts.recordAttempt({
      userId: uid, ownerType: "item", ownerId: "k2p-i3", answer: null, score: 1, maxScore: 1,
      learnerRating: 3, attemptedAt: then, idempotencyKey: "k2p-off-1",
    })
    const m = await memory("k2p-e3")
    expect(m!.lastReview!.getTime()).toBe(then.getTime())
    expect(r.applied[0]!.due.getTime()).toBe(m!.due.getTime())
    const older = await attempts.recordAttempt({
      userId: uid, ownerType: "item", ownerId: "k2p-i3", answer: null, score: 0, maxScore: 1,
      learnerRating: 1, attemptedAt: new Date(then.getTime() - DAY), idempotencyKey: "k2p-off-0",
    })
    expect(older).toMatchObject({ replay: false, skipped: "out_of_order", rating: null })
    expect((await memory("k2p-e3"))!.reps).toBe(1)
    await expect(
      attempts.recordAttempt({
        userId: uid, ownerType: "item", ownerId: "k2p-i3", answer: null, score: 1, maxScore: 1,
        learnerRating: 3, attemptedAt: new Date(Date.now() + 3600_000), idempotencyKey: "k2p-future",
      })
    ).rejects.toThrow(/future/)
  })

  it("a multi-element item rates every linked element", async () => {
    await element("k2p-e4a")
    await element("k2p-e4b")
    await db.insert(s.item).values({
      id: "k2p-i4", userId: uid, moduleId: mid, kind: "question", status: "ready", origin: "manual",
      payload: { block: { id: "q", type: "choice", prompt: "?", options: [{ id: "a", text: "a" }, { id: "b", text: "b" }], correct: ["a"] } },
    })
    await db.insert(s.itemElement).values([{ itemId: "k2p-i4", knowledgeElementId: "k2p-e4a" }, { itemId: "k2p-i4", knowledgeElementId: "k2p-e4b" }])
    const r = await attempts.recordAttempt({
      userId: uid, ownerType: "item", ownerId: "k2p-i4", answer: ["b"], score: 0, maxScore: 1,
      confidence: "sure", attemptedAt: new Date(), idempotencyKey: "k2p-multi",
    })
    expect(r.applied.map((a) => a.knowledgeElementId).sort()).toEqual(["k2p-e4a", "k2p-e4b"])
    expect(r.calibrationFlag).toBe(true)
    for (const ke of ["k2p-e4a", "k2p-e4b"]) {
      const m = await memory(ke)
      expect(m!.lastRating).toBe(1)
      // sure and wrong: back after the first learning step
      expect(m!.due.getTime() - m!.lastReview!.getTime()).toBe(60_000)
    }
  })

  it("open answers: stored ungraded, completed exactly once, disputes exclude from readiness", async () => {
    await element("k2p-e5")
    await db.insert(s.item).values({
      id: "k2p-i5", userId: uid, moduleId: mid, kind: "question", status: "ready", origin: "manual",
      payload: { block: { id: "o", type: "short_answer", prompt: "Explain", rubric: [{ id: "r1", text: "x", points: 2 }] } },
    })
    await db.insert(s.itemElement).values({ itemId: "k2p-i5", knowledgeElementId: "k2p-e5" })
    const at = new Date(Date.now() - 60_000)
    const r = await attempts.recordAttempt({
      userId: uid, ownerType: "item", ownerId: "k2p-i5", answer: { text: "because" }, score: null, maxScore: null,
      attemptedAt: at, idempotencyKey: "k2p-open",
    })
    expect(r.skipped).toBe("ungraded")
    expect(await memory("k2p-e5")).toBeUndefined()
    const result = (score: number, confidence: number) => ({
      score, maxScore: 2, criteria: [], feedback: { right: null, missing: null, wrong: null }, sources: [], confidence,
    })
    const low = await grading.applyGrading(uid, r.attemptId, { grader: "ai", result: result(2, 0.4) })
    expect(low).toMatchObject({ completed: false, awaitingSelfGrade: true })
    const g1 = await grading.applyGrading(uid, r.attemptId, { grader: "ai", result: result(1, 0.9), model: "m" })
    expect(g1.completed).toBe(true)
    expect(g1.applied).toHaveLength(1)
    const [row] = await db.select().from(s.attempt).where(eq(s.attempt.id, r.attemptId))
    expect(row).toMatchObject({ score: 1, maxScore: 2, rating: 2 })
    // scheduled as of the answer time
    expect((await memory("k2p-e5"))!.lastReview!.getTime()).toBe(at.getTime())
    const g2 = await grading.applyGrading(uid, r.attemptId, { grader: "ai", result: result(2, 0.95) })
    expect(g2.completed).toBe(false)
    expect((await memory("k2p-e5"))!.reps).toBe(1)

    const counted = async () => {
      const c = await readiness.getCourseReadiness(uid, mid)
      return c?.source === "memory" ? c.summary : null
    }
    const before = (await counted())!
    expect((await grading.disputeGrading(uid, g1.gradingId)).disputed).toBe(false) // not the newest
    expect((await grading.disputeGrading(uid, g2.gradingId)).disputed).toBe(true)
    const during = (await counted())!
    expect(during.excluded.disputed).toBe(before.excluded.disputed + 1)
    await grading.selfGrade(uid, r.attemptId, { score: 2, maxScore: 2 })
    expect((await counted())!.excluded.disputed).toBe(before.excluded.disputed)
  })

  it("finishing a unit rates each element once (lowest wins) and marks all introduced", async () => {
    for (const id of ["k2p-u-a", "k2p-u-b", "k2p-u-c"]) await element(id)
    const choice = (id: string, ke: string) => ({
      id, type: "choice", prompt: "?", options: [{ id: "a", text: "a" }, { id: "b", text: "b" }], correct: ["a"], knowledge_element_id: ke,
    })
    await db.insert(s.unit).values({
      id: "k2p-unit", userId: uid, moduleId: mid, pattern: "worked_example", status: "ready",
      luf: {
        knowledge_element_ids: ["k2p-u-a", "k2p-u-b", "k2p-u-c"],
        steps: [
          { kind: "explore", blocks: [choice("x1", "k2p-u-c")] },
          { kind: "check", blocks: [choice("b1", "k2p-u-a"), choice("b2", "k2p-u-a"), choice("b3", "k2p-u-b")] },
        ],
      },
    })
    const startedAt = new Date(Date.now() - 600_000)
    const block = (blockId: string, score: number, attemptNo: number, key: string) =>
      attempts.recordAttempt({
        userId: uid, ownerType: "unit", ownerId: "k2p-unit", blockId, answer: [], score, maxScore: 1, attemptNo,
        attemptedAt: new Date(startedAt.getTime() + 60_000 * attemptNo), idempotencyKey: key,
      })
    expect((await block("b1", 1, 1, "k2p-b1")).skipped).toBe("deferred_to_unit")
    await block("b2", 1, 2, "k2p-b2") // correct on 2nd try → hard
    await block("b3", 1, 1, "k2p-b3")
    await block("x1", 0, 1, "k2p-x1") // explore: no effect
    const done = await attempts.completeUnit({
      userId: uid, unitId: "k2p-unit", startedAt, finishedAt: new Date(), idempotencyKey: "k2p-unit-run-1",
    })
    const byKe = Object.fromEntries(done.applied.map((a) => [a.knowledgeElementId, a.rating]))
    expect(byKe).toEqual({ "k2p-u-a": 2, "k2p-u-b": 3 })
    expect(done.introduced.sort()).toEqual(["k2p-u-a", "k2p-u-b", "k2p-u-c"])
    const c = await memory("k2p-u-c")
    expect(c!.introducedAt).not.toBeNull()
    expect(c!.reps).toBe(0)
    const again = await attempts.completeUnit({
      userId: uid, unitId: "k2p-unit", startedAt, finishedAt: new Date(), idempotencyKey: "k2p-unit-run-1",
    })
    expect(again.replay).toBe(true)
    expect((await memory("k2p-u-a"))!.reps).toBe(1)
  })

  it("1.x review: one locked transaction, client id makes replays no-ops, times are kept", async () => {
    await db.insert(s.deck).values({ id: "k2p-deck", userId: uid, name: "D" })
    await db.insert(s.flashcard).values({ id: "k2p-card", deckId: "k2p-deck", front: "f", back: "b" })
    const clientId = crypto.randomUUID()
    const when = new Date(Date.now() - 2 * DAY)
    const [a, b] = await Promise.all([
      bridge.reviewLegacyCard({ userId: uid, cardId: "k2p-card", rating: 3, reviewedAt: when, clientId }),
      bridge.reviewLegacyCard({ userId: uid, cardId: "k2p-card", rating: 3, reviewedAt: when, clientId }),
    ])
    expect([a.replay, b.replay].sort()).toEqual([false, true])
    const [card] = await db.select().from(s.flashcard).where(eq(s.flashcard.id, "k2p-card"))
    expect(card!.reps).toBe(1)
    expect(card!.lastReview!.getTime()).toBe(when.getTime())
    const logs = await db.select().from(s.reviewLog).where(eq(s.reviewLog.cardId, "k2p-card"))
    expect(logs.map((l) => l.id)).toEqual([clientId])
    // concurrent different reviews: both land, in order
    await Promise.all([
      bridge.reviewLegacyCard({ userId: uid, cardId: "k2p-card", rating: 3 }),
      bridge.reviewLegacyCard({ userId: uid, cardId: "k2p-card", rating: 2 }),
    ])
    const [after] = await db.select().from(s.flashcard).where(eq(s.flashcard.id, "k2p-card"))
    expect(after!.reps).toBe(3)
    await expect(bridge.reviewLegacyCard({ userId: "someone-else", cardId: "k2p-card", rating: 3 })).rejects.toThrow("Not found")
  })
})
