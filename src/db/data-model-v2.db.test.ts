/**
 * DB-backed smoke test of the 2.0 data model tables and their cascade rules.
 * Skipped unless RUN_DB_TESTS=1 and DATABASE_URL point at a migrated Postgres.
 * Run locally with:
 *   RUN_DB_TESTS=1 DATABASE_URL=postgres://study@localhost:5432/study \
 *     npx vitest run src/db/data-model-v2.db.test.ts
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"
import { eq } from "drizzle-orm"
import { legacyCardPayload, legacyRef, makeLocator, memoryStateFromFlashcard } from "@/lib/model"

vi.mock("server-only", () => ({}))

const RUN = process.env.RUN_DB_TESTS === "1"

function pgCode(error: unknown): string | undefined {
  const e = error as { code?: string; cause?: { code?: string } }
  return e.cause?.code ?? e.code
}

async function expectPgError(promise: Promise<unknown>, code: string) {
  let caught: unknown
  try {
    await promise
  } catch (error) {
    caught = error
  }
  expect(caught, `expected Postgres error ${code}`).toBeDefined()
  expect(pgCode(caught)).toBe(code)
}

describe.skipIf(!RUN)("data model v2 (DB)", () => {
  let db: typeof import("@/db").db
  let s: typeof import("@/db/schema")
  let poly: typeof import("./polymorphic")
  const uid = "wp2t-user"
  const mid = "wp2t-module"

  beforeAll(async () => {
    db = (await import("@/db")).db
    s = await import("@/db/schema")
    poly = await import("./polymorphic")
    await db.delete(s.user).where(eq(s.user.id, uid))
    await db
      .insert(s.user)
      .values({ id: uid, name: "WP2", email: "wp2t@x.de", emailVerified: true })
    await db.insert(s.degreeProgram).values({ id: "wp2t-prog", userId: uid, name: "P" })
    await db.insert(s.semester).values({ id: "wp2t-sem", programId: "wp2t-prog", name: "S" })
    await db.insert(s.studyModule).values({
      id: mid,
      semesterId: "wp2t-sem",
      name: "Economics",
      language: "en",
      profile: { notations: ["latex"], terminologyStrictness: "medium" },
    })
    await db.insert(s.moduleGoal).values({
      id: "wp2t-goal",
      moduleId: mid,
      type: "exam",
      format: "written",
      durationMin: 90,
    })
    await db
      .insert(s.material)
      .values({ id: "wp2t-mat", userId: uid, moduleId: mid, kind: "file", name: "slides.pdf" })
    await db.insert(s.materialChunk).values({
      id: "wp2t-chunk",
      materialId: "wp2t-mat",
      chunkIndex: 0,
      content: "Elasticity is the percent change in quantity over percent change in price.",
      locator: makeLocator("slide", 12),
      headingPath: ["Demand", "Elasticity"],
      figureIds: ["wp2t-fig"],
    })
    await db.insert(s.figure).values({
      id: "wp2t-fig",
      materialId: "wp2t-mat",
      locator: makeLocator("slide", 12),
      storagePath: "u/fig.png",
    })
    await db.insert(s.outlineTopic).values({
      id: "wp2t-topic",
      moduleId: mid,
      userId: uid,
      version: 1,
      title: "Elasticity",
      titleKey: "elasticity",
      effortLearnMin: 30,
      status: "ok",
    })
  })

  afterAll(async () => {
    if (RUN) await db.delete(s.user).where(eq(s.user.id, uid))
  })

  it("stores the learning graph and enforces attempt idempotency", async () => {
    await db.insert(s.knowledgeElement).values({
      id: "wp2t-ke",
      userId: uid,
      moduleId: mid,
      topicId: "wp2t-topic",
      type: "principle",
      title: "Price elasticity of demand",
      statement: "Percentage change in quantity divided by percentage change in price.",
      status: "ready",
      origin: "generated",
      promptVersion: "F03@1",
    })
    await db.insert(s.item).values({
      id: "wp2t-item",
      userId: uid,
      moduleId: mid,
      kind: "card",
      payload: { front: "Define price elasticity.", back: "%ΔQ / %ΔP" },
      status: "ready",
      origin: "generated",
    })
    await db.insert(s.unit).values({
      id: "wp2t-unit",
      userId: uid,
      moduleId: mid,
      topicId: "wp2t-topic",
      pattern: "playground",
      luf: { luf_version: "1.0", steps: [] },
      lufVersion: "1.0",
    })
    await db.insert(s.itemElement).values([
      { itemId: "wp2t-item", knowledgeElementId: "wp2t-ke" },
      { unitId: "wp2t-unit", knowledgeElementId: "wp2t-ke" },
      { unitId: "wp2t-unit", blockId: "b5", knowledgeElementId: "wp2t-ke" },
    ])
    // Exactly one owner per link.
    await expectPgError(db.insert(s.itemElement).values({ knowledgeElementId: "wp2t-ke" }), "23514")
    // The unit-level link (block_id null) is unique too.
    await expectPgError(
      db.insert(s.itemElement).values({ unitId: "wp2t-unit", knowledgeElementId: "wp2t-ke" }),
      "23505"
    )

    await db
      .insert(s.memoryState)
      .values({ userId: uid, knowledgeElementId: "wp2t-ke", lastRating: 3 })
    await expectPgError(
      db.insert(s.memoryState).values({ userId: uid, knowledgeElementId: "wp2t-ke" }),
      "23505"
    )

    const attempt = {
      userId: uid,
      moduleId: mid,
      ownerType: "unit" as const,
      ownerId: "wp2t-unit",
      blockId: "b5",
      knowledgeElementId: "wp2t-ke",
      answer: { selected: ["b"] },
      score: 1,
      maxScore: 1,
      rating: 3,
      idempotencyKey: "client-key-1",
      attemptedAt: new Date("2026-11-27T10:00:00Z"),
    }
    const [first] = await db
      .insert(s.attempt)
      .values({ id: "wp2t-att", ...attempt })
      .returning()
    expect(first!.createdAt.getTime()).toBeGreaterThan(first!.attemptedAt.getTime())
    await expectPgError(db.insert(s.attempt).values(attempt), "23505")
    // The offline replay path: ON CONFLICT DO NOTHING returns no row.
    const replay = await db.insert(s.attempt).values(attempt).onConflictDoNothing().returning()
    expect(replay).toHaveLength(0)

    await db.insert(s.grading).values({
      attemptId: "wp2t-att",
      result: {
        score: 1,
        maxScore: 1,
        criteria: [{ id: "r1", status: "met", points: 1, evidence: "b" }],
        feedback: { right: "ok", missing: null, wrong: null },
        sources: [],
        confidence: 0.9,
      },
      score: 1,
      maxScore: 1,
      cacheKey: "hash",
    })
    await db.insert(s.sourceRef).values({
      userId: uid,
      moduleId: mid,
      ownerType: "knowledge_element",
      ownerId: "wp2t-ke",
      chunkId: "wp2t-chunk",
      materialId: "wp2t-mat",
      locator: makeLocator("slide", 12),
      materialName: "slides.pdf",
    })
    await db.insert(s.feedbackFlag).values({
      userId: uid,
      moduleId: mid,
      ownerType: "item",
      ownerId: "wp2t-item",
      reason: "unclear",
    })
    await db.insert(s.mockExam).values({
      id: "wp2t-mock",
      userId: uid,
      moduleId: mid,
      goalId: "wp2t-goal",
      composition: {
        questions: [{ itemId: "wp2t-item", position: 1, points: 2 }],
        timeLimitMin: 90,
        pointsTotal: 2,
      },
    })
    await db.insert(s.planDay).values({ userId: uid, date: "2026-11-28", plannedMin: 45 })
    await expectPgError(db.insert(s.planDay).values({ userId: uid, date: "2026-11-28" }), "23505")
    await db.insert(s.aiJob).values({
      userId: uid,
      moduleId: mid,
      function: "F03",
      inputRef: { kind: "topic", ids: ["wp2t-topic"] },
      dedupeKey: "F03:topic:wp2t-topic",
    })
    await expectPgError(
      db.insert(s.aiJob).values({
        userId: uid,
        function: "F03",
        inputRef: { kind: "topic", ids: ["wp2t-topic"] },
        dedupeKey: "F03:topic:wp2t-topic",
      }),
      "23505"
    )

    const ke = await db.query.knowledgeElement.findFirst({
      where: eq(s.knowledgeElement.id, "wp2t-ke"),
      with: { links: true, topic: true },
    })
    expect(ke?.links).toHaveLength(3)
    expect(ke?.topic?.title).toBe("Elasticity")
  })

  it("keeps history when sources and topics go away", async () => {
    await db.delete(s.materialChunk).where(eq(s.materialChunk.id, "wp2t-chunk"))
    const [ref] = await db.select().from(s.sourceRef).where(eq(s.sourceRef.ownerId, "wp2t-ke"))
    expect(ref!.chunkId).toBeNull()
    expect(ref!.locator?.label).toBe("slide 12")

    await db.delete(s.material).where(eq(s.material.id, "wp2t-mat"))
    expect(
      await db.select().from(s.figure).where(eq(s.figure.materialId, "wp2t-mat"))
    ).toHaveLength(0)
    const [refAfter] = await db.select().from(s.sourceRef).where(eq(s.sourceRef.ownerId, "wp2t-ke"))
    expect(refAfter!.materialId).toBeNull()
    expect(refAfter!.materialName).toBe("slides.pdf")

    await db.delete(s.outlineTopic).where(eq(s.outlineTopic.id, "wp2t-topic"))
    const ke = await db.query.knowledgeElement.findFirst({
      where: eq(s.knowledgeElement.id, "wp2t-ke"),
    })
    expect(ke?.topicId).toBeNull()
    expect(
      await db.select().from(s.memoryState).where(eq(s.memoryState.knowledgeElementId, "wp2t-ke"))
    ).toHaveLength(1)
    expect(await db.select().from(s.attempt).where(eq(s.attempt.userId, uid))).toHaveLength(1)

    await poly.deleteSourceRefs(db, "knowledge_element", ["wp2t-ke"])
    expect(
      await db.select().from(s.sourceRef).where(eq(s.sourceRef.ownerId, "wp2t-ke"))
    ).toHaveLength(0)
  })

  it("moves a legacy card 1:1 and survives a module delete without a module", async () => {
    await db.insert(s.deck).values({ id: "wp2t-deck", userId: uid, name: "Old deck" })
    const card = {
      id: "wp2t-card",
      deckId: "wp2t-deck",
      front: "Q",
      back: "A",
      due: new Date("2026-12-01T00:00:00Z"),
      stability: 4.2,
      difficulty: 5.1,
      elapsedDays: 3,
      scheduledDays: 4,
      learningSteps: 0,
      reps: 5,
      lapses: 1,
      state: 2,
      lastReview: new Date("2026-11-27T00:00:00Z"),
    }
    await db.insert(s.flashcard).values(card)
    await db.insert(s.knowledgeElement).values({
      id: "wp2t-legacy-ke",
      userId: uid,
      type: "fact",
      title: card.front,
      statement: card.back,
      status: "ready",
      origin: "legacy",
      legacyRef: legacyRef("flashcard", card.id),
    })
    await db.insert(s.item).values({
      id: "wp2t-legacy-item",
      userId: uid,
      deckId: "wp2t-deck",
      kind: "card",
      payload: legacyCardPayload(card),
      status: "ready",
      origin: "legacy",
      legacyRef: legacyRef("flashcard", card.id),
    })
    await db
      .insert(s.itemElement)
      .values({ itemId: "wp2t-legacy-item", knowledgeElementId: "wp2t-legacy-ke" })
    await db
      .insert(s.memoryState)
      .values({
        userId: uid,
        knowledgeElementId: "wp2t-legacy-ke",
        ...memoryStateFromFlashcard(card),
      })
    // Resumable migration: the same legacy ref cannot be inserted twice.
    const again = await db
      .insert(s.item)
      .values({
        userId: uid,
        kind: "card",
        payload: legacyCardPayload(card),
        origin: "legacy",
        legacyRef: legacyRef("flashcard", card.id),
      })
      .onConflictDoNothing()
      .returning()
    expect(again).toHaveLength(0)

    const [state] = await db
      .select()
      .from(s.memoryState)
      .where(eq(s.memoryState.knowledgeElementId, "wp2t-legacy-ke"))
    expect(state).toMatchObject({ stability: 4.2, reps: 5, lapses: 1, state: 2 })
    expect(state!.due.toISOString()).toBe(card.due.toISOString())
  })

  it("deleting the module removes every module-scoped row", async () => {
    await db.delete(s.studyModule).where(eq(s.studyModule.id, mid))
    expect(await db.$count(s.knowledgeElement, eq(s.knowledgeElement.moduleId, mid))).toBe(0)
    expect(await db.$count(s.item, eq(s.item.moduleId, mid))).toBe(0)
    expect(await db.$count(s.unit, eq(s.unit.moduleId, mid))).toBe(0)
    expect(await db.$count(s.attempt, eq(s.attempt.userId, uid))).toBe(0)
    expect(await db.$count(s.feedbackFlag, eq(s.feedbackFlag.userId, uid))).toBe(0)
    expect(await db.$count(s.sourceRef, eq(s.sourceRef.userId, uid))).toBe(0)
    expect(await db.$count(s.mockExam, eq(s.mockExam.userId, uid))).toBe(0)
    expect(await db.$count(s.aiJob, eq(s.aiJob.userId, uid))).toBe(0)
    expect(
      await db.select().from(s.memoryState).where(eq(s.memoryState.knowledgeElementId, "wp2t-ke"))
    ).toHaveLength(0)
    expect(
      await db.select().from(s.grading).where(eq(s.grading.attemptId, "wp2t-att"))
    ).toHaveLength(0)
    expect(
      await db.select().from(s.itemElement).where(eq(s.itemElement.knowledgeElementId, "wp2t-ke"))
    ).toHaveLength(0)
    // Module-less legacy rows belong to the user and stay.
    expect(
      await db
        .select()
        .from(s.memoryState)
        .where(eq(s.memoryState.knowledgeElementId, "wp2t-legacy-ke"))
    ).toHaveLength(1)
    // Deleting the deck deletes its items (1.x semantics) but not the element's state.
    await db.delete(s.deck).where(eq(s.deck.id, "wp2t-deck"))
    expect(await db.select().from(s.item).where(eq(s.item.id, "wp2t-legacy-item"))).toHaveLength(0)
    expect(
      await db
        .select()
        .from(s.memoryState)
        .where(eq(s.memoryState.knowledgeElementId, "wp2t-legacy-ke"))
    ).toHaveLength(1)
  })

  it("deleting the user removes the rest", async () => {
    await db.delete(s.user).where(eq(s.user.id, uid))
    expect(
      await db.select().from(s.knowledgeElement).where(eq(s.knowledgeElement.userId, uid))
    ).toHaveLength(0)
    expect(await db.select().from(s.memoryState).where(eq(s.memoryState.userId, uid))).toHaveLength(
      0
    )
    expect(await db.select().from(s.planDay).where(eq(s.planDay.userId, uid))).toHaveLength(0)
  })
})
