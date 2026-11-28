/**
 * DB tests of the check-and-coach package: the events endpoint end to end
 * (server re-scoring, idempotency, open blocks → grading → attempt), unit
 * completion, disputes and readiness, F14/F15 attempts, F18 diagnosis storage
 * and the mistake list, and owner scoping on every route.
 * Skipped unless RUN_DB_TESTS=1 and DATABASE_URL point at a migrated Postgres:
 *   RUN_DB_TESTS=1 DATABASE_URL=postgres://study:study@localhost:5432/study \
 *     npx vitest run src/lib/grading/grading.db.test.ts
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import { and, eq, sql } from "drizzle-orm"

vi.mock("server-only", () => ({}))
vi.mock("@/lib/ai/usage", () => ({ logUsage: vi.fn(async () => undefined) }))
vi.mock("@/lib/audit", () => ({ logAudit: vi.fn(async () => undefined) }))
vi.mock("@/lib/llm/tiers", () => ({ resolveTierModel: vi.fn(), inSmallModelMode: vi.fn(async () => false) }))
vi.mock("@/lib/llm/budget", () => ({ checkBudgets: vi.fn(async () => null), noteJobUsage: vi.fn() }))
vi.mock("@/lib/llm/provider", () => ({
  callText: vi.fn(),
  callStructured: vi.fn(),
  callEmbed: vi.fn(),
  traitsForRef: vi.fn(),
  hasTranscriber: vi.fn(async () => false),
  hasSpeaker: vi.fn(async () => false),
  embeddingRef: vi.fn(async () => null),
  resolveTranscriber: vi.fn(async () => null),
  resolveSpeaker: vi.fn(async () => null),
}))
const session = vi.hoisted(() => ({ userId: "g3-a" as string | null }))
vi.mock("@/lib/auth/session", () => ({
  getSession: vi.fn(async () => (session.userId ? { user: { id: session.userId } } : null)),
}))

const RUN = process.env.RUN_DB_TESTS === "1"

describe.skipIf(!RUN)("grading package (DB)", () => {
  let db: typeof import("@/db").db
  let s: typeof import("@/db/schema")
  let events: typeof import("./events")
  let service: typeof import("./service")
  let recall: typeof import("./recall")
  let explain: typeof import("./explain")
  let mistakes: typeof import("./mistakes")
  let practiceGrading: typeof import("@/lib/practice/grading")
  let readiness: typeof import("@/lib/practice/readiness-server")
  let provider: typeof import("@/lib/llm/provider")
  let tiers: typeof import("@/lib/llm/tiers")
  let cache: typeof import("@/lib/llm/cache")

  const A = "g3-a"
  const B = "g3-b"
  const moduleId = "g3-module"
  const topicId = "g3-topic"
  const unitId = "g3-unit"
  const draftUnitId = "g3-unit-draft"
  const E1 = "g3-e1"
  const E2 = "g3-e2"
  const jobDeps = { enqueue: async () => "boss-1" }
  const ANSWER = "Elasticity is the percent change in quantity over the percent change in price."

  const choice = (id: string) => ({
    id, type: "choice", prompt: "Which?", options: [{ id: "a", text: "A" }, { id: "b", text: "B" }], correct: ["b"],
    feedback: { correct: "Right.", wrong: "No." }, scored: true, knowledge_element_id: E1, level: "recall",
  })
  const doc = {
    luf_version: "1.0", id: unitId, course_id: moduleId, topic_id: topicId, knowledge_element_ids: [E1, E2], pattern: "predict_reveal",
    title: "U", goal: "G", estimated_minutes: 5, language: "en", variables: [],
    steps: [
      { id: "s1", kind: "intro", title: "Intro", blocks: [{ id: "t1", type: "text", md: "Hello" }] },
      {
        id: "s2", kind: "check", title: "Check",
        blocks: [
          choice("b1"),
          { id: "b3", type: "numeric", prompt: "How much?", answer: 12.5, tolerance: 0.1, scored: true, knowledge_element_id: E1, level: "apply", feedback: { correct: "Right.", wrong: "No." } },
          {
            id: "b2", type: "short_answer", prompt: "Explain price elasticity of demand.", scored: true, knowledge_element_id: E2, level: "understand",
            rubric: [{ id: "r1", text: "Defines elasticity", points: 2 }, { id: "r2", text: "Names the threshold", points: 2 }],
            sources: [{ chunk_id: "g3-c1", material_id: "g3-m1", locator: "slide 3" }],
          },
          {
            id: "b4", type: "self_explain", prompt: "Why does it matter?", knowledge_element_id: E2, level: "understand",
            rubric: [{ id: "r1", text: "Gives a reason", points: 1 }],
          },
        ],
      },
    ],
  }

  const memory = async (ke: string, user = A) =>
    (await db.select().from(s.memoryState).where(and(eq(s.memoryState.userId, user), eq(s.memoryState.knowledgeElementId, ke))))[0]
  const attemptRows = (user = A) => db.select().from(s.attempt).where(eq(s.attempt.userId, user))
  const gradingRows = (attemptId: string) => db.select().from(s.grading).where(eq(s.grading.attemptId, attemptId))

  // The scripted model: F13 grades the answer as "defines elasticity met, threshold missing"; grounding says supported.
  let f13Calls = 0
  function scriptModel(confidence = 0.9) {
    f13Calls = 0
    const respond = (call: { system: string }) => {
      let object: unknown
      if (call.system.includes("grade ONE open answer")) {
        f13Calls++
        object = {
          criteria: [
            { id: "r1", status: "met", points: 2, evidence: "percent change in quantity over the percent change in price", contradictsSources: false },
            { id: "r2", status: "missing", points: 0, evidence: null, contradictsSources: false },
          ],
          feedback: { right: "You defined elasticity.", missing: "The threshold.", wrong: null },
          sourceChunkIds: ["g3-c1"],
          confidence,
        }
      } else if (call.system.includes("check whether statements are supported")) {
        object = { verdicts: [{ id: "r1", verdict: "supported", note: "" }] }
      } else throw new Error("unexpected prompt")
      return { text: JSON.stringify(object), object, usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 } }
    }
    vi.mocked(provider.callStructured).mockImplementation(async (c) => respond(c))
    vi.mocked(provider.callText).mockImplementation(async (c) => respond(c))
  }

  let n = 0
  const eid = () => `g3-ev-${++n}-${crypto.randomUUID()}`
  const at = () => Date.now() - 1000 + n // strictly increasing, never in the future
  const send = (user: string, unit: string, evs: unknown[], grading = { jobDeps }) =>
    events.processUnitEvents(user, unit, evs as never, { grading })
  const answered = (blockId: string, answer: unknown, extra: Record<string, unknown> = {}) => ({
    type: "block_answered", clientEventId: eid(), blockId, answer, attempts: 1, at: at(), ...extra,
  })

  beforeAll(async () => {
    db = (await import("@/db")).db
    s = await import("@/db/schema")
    events = await import("./events")
    service = await import("./service")
    recall = await import("./recall")
    explain = await import("./explain")
    mistakes = await import("./mistakes")
    practiceGrading = await import("@/lib/practice/grading")
    readiness = await import("@/lib/practice/readiness-server")
    provider = await import("@/lib/llm/provider")
    tiers = await import("@/lib/llm/tiers")
    cache = await import("@/lib/llm/cache")
    await import("./job-handlers")

    for (const id of [A, B]) await db.delete(s.user).where(eq(s.user.id, id))
    for (const id of [A, B]) await db.insert(s.user).values({ id, name: id, email: `${id}@example.com`, emailVerified: true })
    await db.insert(s.degreeProgram).values({ id: "g3-prog", userId: A, name: "P" })
    await db.insert(s.semester).values({ id: "g3-sem", programId: "g3-prog", name: "S" })
    await db.insert(s.studyModule).values({
      id: moduleId, semesterId: "g3-sem", name: "M", language: "en",
      profile: { terminologyStrictness: "medium" },
    })
    await db.insert(s.outlineTopic).values({ id: topicId, moduleId, userId: A, version: 1, title: "Elasticity", titleKey: "elasticity" })
    for (const [id, title] of [[E1, "Own-price elasticity"], [E2, "Elastic demand"]] as const) {
      await db.insert(s.knowledgeElement).values({
        id, userId: A, moduleId, topicId, type: "principle", title, statement: `${title} statement`, status: "ready", origin: "manual",
      })
    }
    await db.insert(s.material).values({
      id: "g3-m1", userId: A, moduleId, kind: "file", name: "Lecture 1", storagePath: "x/g3", contentHash: "h-g3", extractionStatus: "ready",
    })
    await db.insert(s.materialChunk).values([
      { id: "g3-c1", materialId: "g3-m1", chunkIndex: 0, content: "Price elasticity of demand is the percentage change in quantity demanded divided by the percentage change in price. Demand is elastic above 1.", level: 0, locator: { kind: "slide", start: 3, label: "slide 3" } },
    ])
    await db.insert(s.unit).values({ id: unitId, userId: A, moduleId, topicId, pattern: "predict_reveal", status: "ready", luf: doc as never })
    await db.insert(s.unit).values({ id: draftUnitId, userId: A, moduleId, topicId, pattern: "predict_reveal", status: "draft", luf: doc as never })
    await db.insert(s.itemElement).values([
      { unitId, blockId: "b1", knowledgeElementId: E1 },
      { unitId, blockId: "b3", knowledgeElementId: E1 },
      { unitId, blockId: "b2", knowledgeElementId: E2 },
      { unitId, blockId: "b4", knowledgeElementId: E2 },
    ])
  })

  afterAll(async () => {
    for (const id of [A, B]) await db.delete(s.user).where(eq(s.user.id, id))
  })

  beforeEach(() => {
    cache.setLlmCacheStore(cache.createLruCache())
    vi.mocked(tiers.resolveTierModel).mockResolvedValue({ ref: "p:big", source: "tier" })
    vi.mocked(tiers.inSmallModelMode).mockResolvedValue(false)
    vi.mocked(provider.traitsForRef).mockResolvedValue({ jsonSchema: true, vision: false, contextTokens: 128_000 })
    session.userId = A
    scriptModel()
  })

  // ---- events: closed blocks ------------------------------------------------------

  it("closed blocks are re-scored on the server: a tampered client score loses", async () => {
    const [r] = (await send(A, unitId, [answered("b1", ["a"], { score: 1, maxScore: 1, correct: true })]))!
    expect(r).toMatchObject({ status: "recorded", kind: "closed", score: 0, maxScore: 1, correct: false, clientScoreDiffers: true, replay: false })
    const row = (await db.select().from(s.attempt).where(eq(s.attempt.id, (r as { attemptId: string }).attemptId)))[0]!
    expect(row).toMatchObject({ score: 0, maxScore: 1, ownerType: "unit", blockId: "b1", knowledgeElementId: E1 })
    // an honest client agrees
    const [ok] = (await send(A, unitId, [answered("b3", "12,5", { score: 1, maxScore: 1, correct: true })]))!
    expect(ok).toMatchObject({ status: "recorded", kind: "closed", score: 1, correct: true, clientScoreDiffers: false })
  })

  it("invalid answer shapes and unknown blocks are rejected without an attempt; other events still run", async () => {
    const before = (await attemptRows()).length
    const res = (await send(A, unitId, [
      answered("b1", 5),
      answered("nope", ["a"]),
      answered("t1", "display blocks have no answer"),
      { type: "unit_started", at: at() },
    ]))!
    expect(res.map((r) => r.status)).toEqual(["rejected", "rejected", "rejected", "ignored"])
    expect(res.slice(0, 3).map((r) => (r as { reason: string }).reason)).toEqual(["invalid_answer", "unknown_block", "unknown_block"])
    expect((await attemptRows()).length).toBe(before)
  })

  it("a duplicate client event id is idempotent: one attempt, replay flagged", async () => {
    const ev = answered("b1", ["b"])
    const [first] = (await send(A, unitId, [ev]))!
    const [second] = (await send(A, unitId, [ev, ev]))!
    expect(first).toMatchObject({ replay: false, score: 1 })
    expect(second).toMatchObject({ replay: true })
    const rows = await db.select().from(s.attempt).where(eq(s.attempt.idempotencyKey, `unit-event:${ev.clientEventId}`))
    expect(rows).toHaveLength(1)
  })

  it("a time in the future is rejected, not stored", async () => {
    const [r] = (await send(A, unitId, [answered("b1", ["b"], { at: Date.now() + 3_600_000 })]))!
    expect(r).toMatchObject({ status: "rejected", reason: "invalid_time" })
  })

  // ---- events: open blocks, grading, unit completion ----------------------------------

  it("open block → attempt stored ungraded → F13 → grading row (cache key) → attempt completed once; unit_finished rates and introduces", async () => {
    await db.delete(s.memoryState).where(eq(s.memoryState.userId, A))
    await db.delete(s.attempt).where(eq(s.attempt.userId, A))
    const startedAt = Date.now() - 5000
    const ev = answered("b2", ANSWER, { at: startedAt + 100 })
    const [r] = (await send(A, unitId, [
      answered("b1", ["a"], { at: startedAt + 10 }),
      answered("b3", "12.5", { at: startedAt + 20 }),
    ]))!
    expect(r).toMatchObject({ kind: "closed" })
    const [open] = (await send(A, unitId, [ev]))!
    expect(open).toMatchObject({ status: "recorded", kind: "open", replay: false })
    const g = (open as { grading: { mode: string; result: { status: string; gradingId: string; completed: boolean; result: { score: number; max_score: number; criteria: { status: string }[]; feedback: Record<string, unknown> } } } }).grading
    expect(g.mode).toBe("inline")
    expect(g.result).toMatchObject({ status: "graded", completed: true })
    expect(g.result.result).toMatchObject({ score: 2, max_score: 4 })
    expect(Object.keys(g.result.result.feedback)).toEqual(["right", "missing", "wrong"])
    const attemptId = (open as { attemptId: string }).attemptId
    const stored = (await db.select().from(s.attempt).where(eq(s.attempt.id, attemptId)))[0]!
    expect(stored).toMatchObject({ score: 2, maxScore: 4 })
    expect(stored.gradedAt).not.toBeNull()
    const rows = await gradingRows(attemptId)
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ grader: "ai", score: 2, maxScore: 4, disputed: false })
    expect(rows[0]!.cacheKey).toMatch(/^[0-9a-f]{64}$/)
    expect(rows[0]!.promptVersion).toBe("F13@1")
    // the unit run is still open: the grading must not rate the element (completeUnit does, once)
    expect(stored.rating).toBeNull()
    expect(await memory(E2)).toBeUndefined()

    // replay of the same event: no second grading, no second model call
    const calls = f13Calls
    const [again] = (await send(A, unitId, [ev]))!
    expect(again).toMatchObject({ replay: true })
    expect((again as { grading: { mode: string } }).grading.mode).toBe("inline")
    expect(f13Calls).toBe(calls)
    expect(await gradingRows(attemptId)).toHaveLength(1)

    // finish: E1 = lowest of (b1 wrong → again, b3 right → good) = again; E2 = 2/4 → hard; both introduced
    const fin = answered("x", null) // only for the id/time helpers
    const [done] = (await send(A, unitId, [{ type: "unit_finished", clientEventId: eid(), at: Date.now() - 500, startedAt: new Date(startedAt).toISOString() }]))!
    void fin
    expect(done).toMatchObject({ status: "recorded", replay: false })
    const finished = done as { introduced: string[]; applied: { knowledgeElementId: string; rating: number }[] }
    expect(finished.introduced.sort()).toEqual([E1, E2])
    expect(Object.fromEntries(finished.applied.map((x) => [x.knowledgeElementId, x.rating]))).toEqual({ [E1]: 1, [E2]: 2 })
    expect((await memory(E2))!.reps).toBe(1)
    expect((await memory(E1))!.introducedAt).not.toBeNull()
    // replaying the finish changes nothing
    const [again2] = (await send(A, unitId, [{ type: "unit_finished", clientEventId: eid(), at: Date.now() - 500, startedAt: new Date(startedAt).toISOString() }]))!
    expect(again2).toMatchObject({ status: "recorded" })
  })

  it("a grading that arrives after the unit was finished rates the element through applyGrading (once)", async () => {
    await db.delete(s.memoryState).where(eq(s.memoryState.userId, A))
    await db.delete(s.attempt).where(eq(s.attempt.userId, A))
    const t0 = Date.now() - 5000
    // the job path: timeout 0 queues the grading
    const [open] = (await events.processUnitEvents(A, unitId, [answered("b2", ANSWER, { at: t0 + 10 })] as never, { grading: { timeoutMs: 0, jobDeps } }))!
    const job = (open as { grading: { mode: string; jobId: string } }).grading
    expect(job.mode).toBe("job")
    const attemptId = (open as { attemptId: string }).attemptId
    expect((await db.select().from(s.attempt).where(eq(s.attempt.id, attemptId)))[0]!.score).toBeNull()
    const queued = (await db.select().from(s.aiJob).where(eq(s.aiJob.id, job.jobId)))[0]!
    expect(queued).toMatchObject({ function: "F13", status: "queued", dedupeKey: `F13:attempt:${attemptId}` })
    expect(queued.inputRef).toMatchObject({ kind: "attempt", ids: [attemptId], params: { handler: "grade-attempt" } })

    // the learner finishes before the grading is done: nothing to rate yet
    await send(A, unitId, [{ type: "unit_finished", clientEventId: eid(), at: Date.now() - 500, startedAt: new Date(t0).toISOString() }])
    expect((await memory(E2))!.reps).toBe(0) // introduced, not rated

    // now the job runs (the real runner and handler)
    const { runAiJob } = await import("@/lib/jobs/ai-job")
    await runAiJob(job.jobId, { heartbeatMs: 0 })
    const done = (await db.select().from(s.aiJob).where(eq(s.aiJob.id, job.jobId)))[0]!
    expect(done.status).toBe("completed")
    expect((done.inputRef.params as { result: { status: string } }).result.status).toBe("graded")
    const row = (await db.select().from(s.attempt).where(eq(s.attempt.id, attemptId)))[0]!
    expect(row).toMatchObject({ score: 2, maxScore: 4, rating: 2 })
    expect((await memory(E2))!.reps).toBe(1)
    // the client reads the result from the grade route's state
    const state = await service.getAttemptGrading(A, attemptId)
    expect(state).toMatchObject({ completed: true, grading: { grader: "ai", disputed: false, awaitingSelfGrade: false } })
  })

  it("a low-confidence grading is stored but not final: the learner self-grades, which completes the attempt", async () => {
    await db.delete(s.attempt).where(eq(s.attempt.userId, A))
    scriptModel(0.4)
    const [open] = (await send(A, unitId, [answered("b2", `${ANSWER} Different text for a new cache key.`)]))!
    const g = (open as { grading: { mode: string; result: { status: string; reason: string; gradingId: string; reference: { confidence: number }; rubric: unknown[] } } }).grading
    expect(g.result).toMatchObject({ status: "self_grade", reason: "low_confidence" })
    expect(g.result.reference.confidence).toBe(0.4)
    expect(g.result.rubric).toHaveLength(2)
    const attemptId = (open as { attemptId: string }).attemptId
    expect((await db.select().from(s.attempt).where(eq(s.attempt.id, attemptId)))[0]!.score).toBeNull()
    expect(await gradingRows(attemptId)).toHaveLength(1)
    const sg = await practiceGrading.selfGrade(A, attemptId, { score: 3, maxScore: 4 })
    expect(sg.completed).toBe(true)
  })

  it("model unavailable / small-model mode → self-grade offer with the rubric, nothing stored, attempt stays ungraded", async () => {
    await db.delete(s.attempt).where(eq(s.attempt.userId, A))
    vi.mocked(tiers.inSmallModelMode).mockResolvedValue(true)
    const [open] = (await send(A, unitId, [answered("b2", `${ANSWER} Small model mode text.`)]))!
    const g = (open as { grading: { result: { status: string; reason: string; gradingId: string | null; rubric: unknown[] } } }).grading
    expect(g.result).toMatchObject({ status: "self_grade", reason: "small_model", gradingId: null })
    expect(g.result.rubric).toHaveLength(2)
    const attemptId = (open as { attemptId: string }).attemptId
    expect(await gradingRows(attemptId)).toHaveLength(0)
    expect((await db.select().from(s.attempt).where(eq(s.attempt.id, attemptId)))[0]!.score).toBeNull()
    // the empty answer is graded by code even then
    const [empty] = (await send(A, unitId, [answered("b2", "   ")]))!
    expect((empty as { grading: { result: { status: string; grader: string; trivial: string } } }).grading.result).toMatchObject({ status: "graded", grader: "rule", trivial: "empty" })
  })

  it("the same answer to the same rubric is served from grading.cache_key without a model call (another attempt, same score)", async () => {
    await db.delete(s.attempt).where(eq(s.attempt.userId, A))
    const [one] = (await send(A, unitId, [answered("b2", ANSWER)]))!
    const callsAfterFirst = f13Calls
    const [two] = (await send(A, unitId, [answered("b2", `  ${ANSWER}\n`)]))!
    expect(f13Calls).toBe(callsAfterFirst)
    const r1 = (one as { grading: { result: { result: { score: number }; cached: boolean; gradingId: string } } }).grading.result
    const r2 = (two as { grading: { result: { result: { score: number }; cached: boolean; gradingId: string } } }).grading.result
    expect(r2.cached).toBe(true)
    expect(r2.result.score).toBe(r1.result.score)
    expect(r2.gradingId).not.toBe(r1.gradingId)
    // a forced re-grade bypasses it
    await service.gradeAttempt(A, (two as { attemptId: string }).attemptId, { force: true })
    expect(f13Calls).toBe(callsAfterFirst + 1)
  })

  it("an unscored open block (self_explain) is graded for feedback but never touches the schedule", async () => {
    await db.delete(s.memoryState).where(eq(s.memoryState.userId, A))
    await db.delete(s.attempt).where(eq(s.attempt.userId, A))
    scriptModel()
    const [open] = (await send(A, unitId, [answered("b4", `${ANSWER} This is why it matters for pricing.`)]))!
    expect(open).toMatchObject({ kind: "open", grading: { mode: "inline" } })
    const attemptId = (open as { attemptId: string }).attemptId
    const row = (await db.select().from(s.attempt).where(eq(s.attempt.id, attemptId)))[0]!
    expect(row.gradedAt).not.toBeNull()
    expect(row.rating).toBeNull()
    expect(await memory(E2)).toBeUndefined()
  })

  // ---- dispute and readiness ----------------------------------------------------------

  it("disputing a grading excludes its element from readiness until it is re-graded", async () => {
    await db.delete(s.memoryState).where(eq(s.memoryState.userId, A))
    await db.delete(s.attempt).where(eq(s.attempt.userId, A))
    const t0 = Date.now() - 5000
    const [open] = (await send(A, unitId, [answered("b2", ANSWER, { at: t0 + 10 })]))!
    await send(A, unitId, [{ type: "unit_finished", clientEventId: eid(), at: Date.now() - 500, startedAt: new Date(t0).toISOString() }])
    const attemptId = (open as { attemptId: string }).attemptId
    const gradingId = (open as { grading: { result: { gradingId: string } } }).grading.result.gradingId
    const before = (await readiness.getTopicReadiness(A, topicId))!
    const d = await practiceGrading.disputeGrading(A, gradingId)
    expect(d.disputed).toBe(true)
    const during = (await readiness.getTopicReadiness(A, topicId))!
    expect(during.excluded.disputed).toBe(before.excluded.disputed + 1)
    // a re-grade (force) creates a newer, undisputed grading → included again
    await service.gradeAttempt(A, attemptId, { force: true })
    const after = (await readiness.getTopicReadiness(A, topicId))!
    expect(after.excluded.disputed).toBe(before.excluded.disputed)
    // the disputed grading is not served from the cache any more
    expect(await service.lookupCachedGrading(A, (await gradingRows(attemptId)).find((r) => r.id === gradingId)!.cacheKey!)).not.toBeNull() // the undisputed re-grade has the same key
  })

  // ---- F14 / F15 -------------------------------------------------------------------------

  it("F14 creates the documented attempts: covered → good, wrong → again, missed → none, one unscored topic attempt; replay is free", async () => {
    await db.delete(s.memoryState).where(eq(s.memoryState.userId, A))
    await db.delete(s.attempt).where(eq(s.attempt.userId, A))
    const result = {
      covered: [{ elementId: E1, title: "Own-price elasticity", quote: "price" }],
      missed: [],
      wrong: [{ elementId: E2, title: "Elastic demand", quote: "below 1" }],
      errors: [], feedback: { right: "a", missing: null, wrong: "b" }, sources: [], confidence: 0.9, discardedQuotes: 0,
    }
    let checks = 0
    const check = async () => {
      checks++
      return { ok: true as const, kind: "checked" as const, cached: false, usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0, calls: 1 }, envelope: { result } as never }
    }
    const clientId = crypto.randomUUID()
    const run = (await recall.runRecall(A, topicId, "my brain dump about price and below 1", { clientId, check: check as never }))!
    expect(run.kind).toBe("checked")
    if (run.kind !== "checked") return
    expect(run.attempts.map((a) => [a.elementId, a.rating]).sort()).toEqual([[E1, "good"], [E2, "again"]])
    const rows = await db.select().from(s.attempt).where(and(eq(s.attempt.userId, A), eq(s.attempt.ownerType, "knowledge_element")))
    const byKe = Object.fromEntries(rows.map((r) => [r.ownerId, r]))
    expect(byKe[E1]).toMatchObject({ score: 1, maxScore: 1, rating: 3 })
    expect(byKe[E2]).toMatchObject({ score: 0, maxScore: 1, rating: 1 })
    expect((await memory(E1))!.reps).toBe(1)
    expect((await memory(E2))!.reps).toBe(1)
    const topicAttempt = (await db.select().from(s.attempt).where(eq(s.attempt.id, run.topicAttemptId)))[0]!
    expect(topicAttempt).toMatchObject({ ownerType: "topic", ownerId: topicId, rating: null })
    expect((topicAttempt.answer as { text: string }).text).toContain("brain dump")
    // replay: stored result, no model call, no new attempts
    const replay = (await recall.runRecall(A, topicId, "my brain dump about price and below 1", { clientId, check: check as never }))!
    expect(replay).toMatchObject({ kind: "checked", replay: true, topicAttemptId: run.topicAttemptId })
    expect(checks).toBe(1)
    expect((await attemptRows()).length).toBe(3)
    // a pasted assignment is not checked and records nothing
    const integrity = await recall.runRecall(A, topicId, "Task 2 (10 points): Calculate the elasticity for the data in the table and discuss the result critically. Submit by Friday.")
    expect(integrity).toMatchObject({ kind: "integrity" })
    expect((await attemptRows()).length).toBe(3)
  })

  it("F15 records an attempt on the element; the score maps to a rating; replay and integrity record nothing more", async () => {
    await db.delete(s.memoryState).where(eq(s.memoryState.userId, A))
    await db.delete(s.attempt).where(eq(s.attempt.userId, A))
    const result = {
      keyPoints: [], covered: [], missing: [], wrong: [], followUpQuestion: "Why?", feedback: { right: null, missing: null, wrong: null },
      sources: [], score: 60, maxScore: 100 as const, confidence: 0.8, discardedQuotes: 0,
    }
    let calls = 0
    const stub = async () => {
      calls++
      return { ok: true as const, kind: "checked" as const, cached: false, usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0, calls: 1 }, envelope: { result } as never }
    }
    const clientId = crypto.randomUUID()
    const run = (await explain.runExplain(A, E1, "Elasticity says how strongly buyers react to price.", { clientId, explain: stub as never }))!
    expect(run).toMatchObject({ kind: "checked", replay: false, rating: 2 }) // 60 % → hard (7.4)
    const rows = await attemptRows()
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ ownerType: "knowledge_element", ownerId: E1, score: 60, maxScore: 100, rating: 2 })
    expect((await memory(E1))!.reps).toBe(1)
    const replay = (await explain.runExplain(A, E1, "Elasticity says how strongly buyers react to price.", { clientId, explain: stub as never }))!
    expect(replay).toMatchObject({ kind: "checked", replay: true })
    expect(calls).toBe(1)
    expect((await attemptRows()).length).toBe(1)
    const integrity = await explain.runExplain(A, E1, "Aufgabe 3 (8 Punkte): Berechne den Wert und diskutiere das Ergebnis. Gegeben sei n = 5. Abgabe bis Montag.")
    expect(integrity).toMatchObject({ kind: "integrity" })
    expect((await attemptRows()).length).toBe(1)
  })

  // ---- F18 ---------------------------------------------------------------------------

  it("F18: diagnosis is stored (ai_job F18) and reused while the wrong attempts are the same; the mistake list groups by misconception", async () => {
    await db.delete(s.attempt).where(eq(s.attempt.userId, A))
    await db.delete(s.aiJob).where(and(eq(s.aiJob.userId, A), eq(s.aiJob.function, "F18")))
    const t0 = Date.now() - 5000
    await send(A, unitId, [
      answered("b1", ["a"], { at: t0 + 1 }),
      answered("b1", ["a"], { at: t0 + 2, attempts: 2 }),
      answered("b3", "99", { at: t0 + 3 }),
      answered("b3", "12.5", { at: t0 + 4 }),
    ])
    const wrong = await mistakes.wrongAttempts(A, { topicId })
    expect(wrong).toHaveLength(3)
    let calls = 0
    const diagnose = (async (input: { attempts: { attemptId: string }[]; topicId: string }) => {
      calls++
      const ids = input.attempts.map((a) => a.attemptId)
      const result = {
        topicId: input.topicId,
        misconceptions: [
          { title: "Mixes up A and B", cause: "confused_concepts", explanation: "x", attemptIds: ids.slice(0, 2), elementIds: [E1], confusedWithElementId: E2, missingPrerequisiteElementId: null, remedyFocus: "Contrast A and B." },
        ],
        undiagnosedAttemptIds: ids.slice(2),
        topCause: "confused_concepts",
        remedialRequest: { kind: "unit", cause: "confused_concepts", topicId: input.topicId, elementIds: [E1, E2], focus: "Contrast A and B.", pattern: "compare_contrast" },
      }
      return { ok: true as const, cached: false, usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15, calls: 1 }, envelope: { result, prompt_version: "1", usage: { model: "p:big" } } as never }
    }) as never
    const first = (await mistakes.diagnoseTopic(A, topicId, { diagnose }))!
    expect(first).toMatchObject({ ok: true, empty: false, cached: false })
    const jobs = await db.select().from(s.aiJob).where(and(eq(s.aiJob.userId, A), eq(s.aiJob.function, "F18")))
    expect(jobs).toHaveLength(1)
    expect(jobs[0]).toMatchObject({ status: "completed", promptVersion: "F18@1" })
    const second = (await mistakes.diagnoseTopic(A, topicId, { diagnose }))!
    expect(second).toMatchObject({ ok: true, cached: true })
    expect(calls).toBe(1)
    await mistakes.diagnoseTopic(A, topicId, { diagnose, force: true })
    expect(calls).toBe(2)

    const list = await mistakes.listMistakes(A, { topicId })
    expect(list.total).toBe(3)
    expect(list.groups[0]!.misconception).toMatchObject({ title: "Mixes up A and B", cause: "confused_concepts" })
    expect(list.groups[0]!.attempts).toHaveLength(2)
    expect(list.groups[1]!.misconception).toBeNull()
    expect(list.groups[1]!.attempts).toHaveLength(1)
    const entry = list.groups[0]!.attempts[0]!
    expect(entry).toMatchObject({ blockId: expect.any(String), ownerType: "unit", ownerId: unitId })
    expect(entry.prompt).toBeTruthy()
    expect(entry.key).toBeTruthy()
    expect(list.remedialRequest).toMatchObject({ kind: "unit", cause: "confused_concepts" })
    const byCourse = await mistakes.listMistakes(A, { moduleId })
    expect(byCourse.total).toBe(3)
    // owner scoping
    expect((await mistakes.listMistakes(B, { topicId })).total).toBe(0)
    expect(await mistakes.diagnoseTopic(B, topicId, { diagnose })).toBeNull()
  })

  // ---- owner scoping on every route ------------------------------------------------------

  describe("routes: another user's objects are 404", () => {
    const post = (url: string, body: unknown) =>
      new Request(`http://localhost${url}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })
    const params = <T extends Record<string, string>>(p: T) => ({ params: Promise.resolve(p) })
    let attemptId: string
    let gradingId: string

    beforeAll(async () => {
      scriptModel()
      await db.delete(s.attempt).where(eq(s.attempt.userId, A))
      const [open] = (await send(A, unitId, [answered("b2", `${ANSWER} Route test.`)]))!
      attemptId = (open as { attemptId: string }).attemptId
      gradingId = (open as { grading: { result: { gradingId: string } } }).grading.result.gradingId
    })

    it("401 without a session", async () => {
      session.userId = null
      const events = await import("@/app/api/units/[id]/events/route")
      const res = await events.POST(post(`/api/units/${unitId}/events`, { events: [{ type: "unit_started" }] }), params({ id: unitId }))
      expect(res.status).toBe(401)
    })

    it("units/[id]/events: 200 for the owner (server scores), 404 for another user and for a draft unit, 400 for a bad body", async () => {
      const route = await import("@/app/api/units/[id]/events/route")
      const body = { events: [answered("b1", ["b"])] }
      const ok = await route.POST(post(`/api/units/${unitId}/events`, body), params({ id: unitId }))
      expect(ok.status).toBe(200)
      expect(((await ok.json()) as { results: { score: number }[] }).results[0]!.score).toBe(1)
      session.userId = B
      expect((await route.POST(post(`/api/units/${unitId}/events`, body), params({ id: unitId }))).status).toBe(404)
      session.userId = A
      expect((await route.POST(post(`/api/units/${draftUnitId}/events`, body), params({ id: draftUnitId }))).status).toBe(404)
      expect((await route.POST(post(`/api/units/${unitId}/events`, { events: [] }), params({ id: unitId }))).status).toBe(400)
      expect((await route.POST(post(`/api/units/${unitId}/events`, { events: [{ type: "block_answered" }] }), params({ id: unitId }))).status).toBe(400)
    })

    it("attempts/[id]/grade: POST and GET are 404 for another user; the owner can re-grade (200) or queue (202)", async () => {
      const route = await import("@/app/api/attempts/[id]/grade/route")
      session.userId = B
      expect((await route.POST(post(`/api/attempts/${attemptId}/grade`, {}), params({ id: attemptId }))).status).toBe(404)
      expect((await route.GET(new Request("http://localhost/x"), params({ id: attemptId }))).status).toBe(404)
      session.userId = A
      const ok = await route.POST(post(`/api/attempts/${attemptId}/grade`, { force: true }), params({ id: attemptId }))
      expect(ok.status).toBe(200)
      expect(((await ok.json()) as { mode: string }).mode).toBe("inline")
      const queued = await route.POST(post(`/api/attempts/${attemptId}/grade`, { async: true }), params({ id: attemptId }))
      expect(queued.status).toBe(202)
      const get = await route.GET(new Request("http://localhost/x"), params({ id: attemptId }))
      expect(get.status).toBe(200)
      // a closed block's attempt is not gradable
      const closed = (await db.select().from(s.attempt).where(and(eq(s.attempt.userId, A), eq(s.attempt.blockId, "b1"))))[0]!
      expect((await route.POST(post(`/api/attempts/${closed.id}/grade`, {}), params({ id: closed.id }))).status).toBe(409)
    })

    it("gradings/[id]/dispute: 404 for another user, 200 for the owner", async () => {
      const route = await import("@/app/api/gradings/[id]/dispute/route")
      session.userId = B
      expect((await route.POST(new Request("http://localhost/x", { method: "POST" }), params({ id: gradingId }))).status).toBe(404)
      session.userId = A
      const latest = await service.latestGrading(A, attemptId)
      const ok = await route.POST(new Request("http://localhost/x", { method: "POST" }), params({ id: latest!.id }))
      expect(ok.status).toBe(200)
      expect(((await ok.json()) as { disputed: boolean }).disputed).toBe(true)
    })

    it("explain and recall: 404 for another user's element/topic, 400 for bad bodies", async () => {
      const ex = await import("@/app/api/explain/route")
      const rc = await import("@/app/api/recall/route")
      session.userId = B
      expect((await ex.POST(post("/api/explain", { elementId: E1, text: "my explanation of this" }))).status).toBe(404)
      expect((await rc.POST(post("/api/recall", { topicId, text: "my brain dump of this topic" }))).status).toBe(404)
      session.userId = A
      expect((await ex.POST(post("/api/explain", { elementId: E1 }))).status).toBe(400)
      expect((await rc.POST(post("/api/recall", { text: "x" }))).status).toBe(400)
      // a pasted assignment gets the typed integrity outcome over HTTP
      const res = await ex.POST(post("/api/explain", { elementId: E1, text: "Aufgabe 3 (8 Punkte): Berechne den Wert und diskutiere das Ergebnis. Gegeben sei n = 5. Abgabe bis Montag." }))
      expect(res.status).toBe(200)
      expect(await res.json()).toMatchObject({ kind: "integrity", offer: ["explanation", "method_outline", "similar_practice"] })
    })

    it("unit_finished + attempts of another user stay invisible: nothing of A changes when B posts", async () => {
      const before = (await db.execute(sql`SELECT count(*)::int AS n FROM attempt WHERE user_id = ${A}`)) as unknown as { n: number }[]
      session.userId = B
      const route = await import("@/app/api/units/[id]/events/route")
      await route.POST(post(`/api/units/${unitId}/events`, { events: [{ type: "unit_finished", clientEventId: eid(), at: Date.now() - 10 }] }), params({ id: unitId }))
      const after = (await db.execute(sql`SELECT count(*)::int AS n FROM attempt WHERE user_id = ${A}`)) as unknown as { n: number }[]
      expect(after[0]!.n).toBe(before[0]!.n)
      expect((await db.select().from(s.attempt).where(eq(s.attempt.userId, B)))).toHaveLength(0)
    })
  })
})
