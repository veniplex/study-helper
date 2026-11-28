/**
 * DB integration test of the knowledge package: retrieval scoping, the course
 * knowledge pipeline as a resumable AI job (F04 -> F02 -> F03), idempotency,
 * learner edits, retirement, validation, pausing, cancelling, dedupe keys, the
 * job API and the SSE stream. Skipped unless RUN_DB_TESTS=1 with a migrated
 * Postgres (pgvector):
 *
 *   RUN_DB_TESTS=1 DATABASE_URL=postgres://study:pw@localhost:55441/study \
 *     npx vitest run src/lib/knowledge/knowledge.db.test.ts
 *
 * The model provider is a scripted fake (golden courses); everything else is
 * real: gateway, prompts, validators, persistence, runner.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"

const RUN = process.env.RUN_DB_TESTS === "1"

const h = vi.hoisted(() => ({
  ai: { defaultEmbeddingModel: "fake:embed" as string | null, monthlyTokenLimitPerUser: 0 },
  small: false,
  tierOk: true,
  budget: null as null | { kind: "budget_exceeded"; scope: "daily"; message: string },
  over: false,
  session: null as null | { user: { id: string } },
}))

vi.mock("server-only", () => ({}))
vi.mock("@/lib/settings", () => ({
  getSetting: vi.fn(async (key: string) => (key === "ai" ? h.ai : null)),
  setSetting: vi.fn(),
}))
vi.mock("@/lib/ai/registry", () => ({
  getEmbeddingModel: vi.fn(async () => ({})),
  getLanguageModel: vi.fn(async () => ({})),
  resolveModelForUser: vi.fn(async () => null),
  getTranscriptionModel: vi.fn(async () => null),
}))
vi.mock("@/lib/ai/run", () => ({
  runAi: vi.fn(async (_ctx: unknown, fn: () => Promise<{ usage?: { inputTokens?: number; outputTokens?: number } }>) => {
    const r = await fn()
    const u = r.usage ?? {}
    return Object.assign(r, {
      aiUsage: {
        inputTokens: u.inputTokens ?? 0,
        outputTokens: u.outputTokens ?? 0,
        totalTokens: (u.inputTokens ?? 0) + (u.outputTokens ?? 0),
      },
    })
  }),
  usageFromError: () => null,
  recordAiAudit: vi.fn(async () => {}),
  recordAiUsage: vi.fn(async () => {}),
}))
vi.mock("@/lib/ai/usage", () => ({
  isOverLimit: vi.fn(async () => h.over),
  logUsage: vi.fn(async () => undefined),
  monthlyUsage: vi.fn(async () => ({ used: 0, limit: 0 })),
  dailyUsage: vi.fn(async () => ({ used: 0, limit: 0 })),
  jobUsage: vi.fn(async () => ({ used: 0, limit: 0 })),
}))
vi.mock("@/lib/audit", () => ({ logAudit: vi.fn(async () => undefined) }))
vi.mock("@/lib/llm/tiers", () => ({
  resolveTierModel: vi.fn(async () => (h.tierOk ? { ref: "p:big", source: "tier" } : null)),
  inSmallModelMode: vi.fn(async () => h.small),
}))
vi.mock("@/lib/llm/budget", () => ({ checkBudgets: vi.fn(async () => h.budget), noteJobUsage: vi.fn() }))
vi.mock("@/lib/llm/provider", () => ({
  callText: vi.fn(),
  callStructured: vi.fn(),
  callEmbed: vi.fn(),
  traitsForRef: vi.fn(async () => ({ jsonSchema: true, vision: false, contextTokens: 128_000 })),
  hasTranscriber: vi.fn(async () => false),
  hasSpeaker: vi.fn(async () => false),
  embeddingRef: vi.fn(async () => null),
  resolveTranscriber: vi.fn(async () => null),
  resolveSpeaker: vi.fn(async () => null),
}))
vi.mock("ai", async (importOriginal) => ({
  ...(await importOriginal<typeof import("ai")>()),
  embed: vi.fn(async ({ value }: { value: string }) => ({ embedding: [value.length, 1, 0] })),
}))
const enqueueAiJob = vi.fn(async () => "boss-job")
vi.mock("@/lib/jobs", () => ({
  enqueueAiJob,
  enqueueReingestJob: vi.fn(async () => "boss-reingest"),
  enqueueSummarizeMaterial: vi.fn(async () => {}),
  enqueueEmbedMaterial: vi.fn(async () => {}),
  QUEUE_AI_JOB: "ai-job",
  getBoss: vi.fn(async () => ({ cancel: vi.fn(async () => {}) })),
}))
vi.mock("@/lib/auth/session", () => ({ getSession: vi.fn(async () => h.session) }))
vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: vi.fn(() => true),
  tooManyRequests: () => new Response("too many", { status: 429 }),
}))

describe.skipIf(!RUN)("knowledge package (DB)", () => {
  let db: typeof import("@/db").db
  let s: typeof import("@/db/schema")
  let d: typeof import("drizzle-orm")
  let provider: typeof import("@/lib/llm/provider")
  let fakeLib: typeof import("./golden/fake-model")
  let golden: typeof import("./golden")
  let jobs: typeof import("@/lib/jobs/ai-job")
  let orchestrate: typeof import("./orchestrate")
  let handlers: typeof import("./job-handlers")
  let retrieval: typeof import("@/lib/retrieval")
  let queries: typeof import("./queries")
  let edits: typeof import("./topic-edits")
  let sync: typeof import("./elements")
  let ground: typeof import("@/lib/llm/functions/check-grounding")
  let cache: typeof import("@/lib/llm/cache")
  let fake: ReturnType<typeof import("./golden/fake-model").createFakeModel>

  const U1 = "k1-user"
  const U2 = "k1-other"
  const MOD = "k1-mod"
  const MOD_B = "k1-mod-b"
  const MOD_C = "k1-mod-c"
  const noHeartbeat = { heartbeatMs: 0, enqueue: async () => "boss" as string | null }

  function useFake(opts: Partial<import("./golden/fake-model").FakeModelOptions> = {}) {
    fake = fakeLib.createFakeModel({ course: golden.economicsCourse, ...opts })
    vi.mocked(provider.callStructured).mockImplementation(async (call) => fake.respond(call))
    vi.mocked(provider.callText).mockImplementation(async (call) => fake.respond(call))
  }

  async function seedChunks(
    userId: string,
    moduleId: string,
    course: import("./golden").GoldenCourse,
    prefix: string,
    opts: { v2?: boolean } = {}
  ) {
    for (const [m, material] of course.materials.entries()) {
      const id = `${prefix}-m${m + 1}`
      await db.insert(s.material).values({
        id,
        userId,
        moduleId,
        kind: "file",
        name: material.name,
        storagePath: `x/${id}`,
        contentHash: `h-${id}`,
        extractionStatus: "ready",
      })
      await db.insert(s.materialChunk).values(
        material.chunks.map((c, i) => ({
          id: `${prefix}-m${m + 1}-c${i + 1}`,
          materialId: id,
          chunkIndex: i,
          content: c.text,
          level: 0,
          embedding: [c.text.length, 1, 0],
          embeddingModel: "fake:embed",
          locator: c.locator,
          headingPath: opts.v2 === false ? null : c.headingPath,
        }))
      )
    }
  }

  async function resetCourse(moduleId: string) {
    await db.delete(s.aiJob).where(d.eq(s.aiJob.moduleId, moduleId))
    await db.delete(s.knowledgeElement).where(d.eq(s.knowledgeElement.moduleId, moduleId))
    await db.delete(s.outlineTopic).where(d.eq(s.outlineTopic.moduleId, moduleId))
    await db.delete(s.moduleOutline).where(d.eq(s.moduleOutline.moduleId, moduleId))
    await db.update(s.studyModule).set({ profile: null, language: null }).where(d.eq(s.studyModule.id, moduleId))
  }

  async function runPipeline(opts: { force?: boolean; deps?: Parameters<typeof jobs.runAiJob>[1] } = {}) {
    const started = await orchestrate.startCourseKnowledgeJob({ userId: U1, moduleId: MOD, force: opts.force }, noHeartbeat)
    if (!started.ok) throw new Error(started.error.message)
    await jobs.runAiJob(started.jobId, { ...noHeartbeat, ...opts.deps })
    return started.jobId
  }

  const job = (id: string) => db.query.aiJob.findFirst({ where: d.eq(s.aiJob.id, id) })
  const topics = () =>
    db.select().from(s.outlineTopic).where(d.eq(s.outlineTopic.moduleId, MOD)).orderBy(d.asc(s.outlineTopic.sortOrder))
  const elements = (where?: import("drizzle-orm").SQL) =>
    db
      .select()
      .from(s.knowledgeElement)
      .where(d.and(d.eq(s.knowledgeElement.moduleId, MOD), where))
      .orderBy(d.asc(s.knowledgeElement.title))

  beforeAll(async () => {
    ;({ db } = await import("@/db"))
    s = await import("@/db/schema")
    d = await import("drizzle-orm")
    provider = await import("@/lib/llm/provider")
    fakeLib = await import("./golden/fake-model")
    golden = await import("./golden")
    jobs = await import("@/lib/jobs/ai-job")
    orchestrate = await import("./orchestrate")
    handlers = await import("./job-handlers")
    retrieval = await import("@/lib/retrieval")
    queries = await import("./queries")
    edits = await import("./topic-edits")
    sync = await import("./elements")
    ground = await import("@/lib/llm/functions/check-grounding")
    cache = await import("@/lib/llm/cache")

    for (const u of [U1, U2]) await db.delete(s.user).where(d.eq(s.user.id, u))
    for (const [u, name] of [[U1, "k1a"], [U2, "k1b"]] as const) {
      await db.insert(s.user).values({ id: u, name, email: `${name}@x.de`, emailVerified: true })
      await db.insert(s.degreeProgram).values({ id: `${u}-prog`, userId: u, name: "P", gradingSystem: "german", sortOrder: 0, thesisMaxAttempts: 1 })
      await db.insert(s.semester).values({ id: `${u}-sem`, programId: `${u}-prog`, name: "S", sortOrder: 0 })
    }
    await db.insert(s.studyModule).values([
      { id: MOD, semesterId: `${U1}-sem`, name: "Economics", status: "active", sortOrder: 0 },
      { id: MOD_B, semesterId: `${U1}-sem`, name: "Other course", status: "active", sortOrder: 1 },
      { id: MOD_C, semesterId: `${U2}-sem`, name: "Foreign course", status: "active", sortOrder: 0 },
    ])
    await seedChunks(U1, MOD, golden.economicsCourse, "k1a")
    // Other course of the same user and a course of another user, both mentioning elasticity.
    await seedChunks(U1, MOD_B, golden.economicsCourse, "k1b")
    await seedChunks(U2, MOD_C, golden.economicsCourse, "k1c")
  })

  afterAll(async () => {
    if (!RUN) return
    for (const u of [U1, U2]) await db.delete(s.user).where(d.eq(s.user.id, u))
  })

  beforeEach(async () => {
    vi.clearAllMocks()
    cache.setLlmCacheStore(cache.createLruCache())
    h.small = false
    h.tierOk = true
    h.budget = null
    h.over = false
    h.session = { user: { id: U1 } }
    handlers.knowledgeDeps.extract = { embed: null }
    useFake()
    await resetCourse(MOD)
  })

  // ---- Retrieval ----------------------------------------------------------------

  describe("retrieval", () => {
    it("never returns another user's or another course's chunks", async () => {
      const hits = await retrieval.retrieveCourseChunks({ userId: U1, moduleId: MOD, query: "price elasticity demand", limit: 20 })
      expect(hits.length).toBeGreaterThan(0)
      for (const hit of hits) {
        expect(hit.chunkId.startsWith("k1a-")).toBe(true)
        expect(hit.locator?.label).toBeTruthy()
        expect(hit.headingPath?.length).toBeGreaterThan(0)
        expect(hit.materialName).toMatch(/Lecture/)
      }
      // Asking for the foreign course with my user id finds nothing; so does the reverse.
      expect(await retrieval.retrieveCourseChunks({ userId: U1, moduleId: MOD_C, query: "price elasticity demand" })).toEqual([])
      expect(await retrieval.retrieveCourseChunks({ userId: U2, moduleId: MOD, query: "price elasticity demand" })).toEqual([])
    })

    it("restricts to topics and materials and uses the course language for the lexical leg", async () => {
      await runPipeline()
      const [t1, t2] = await topics()
      const inT2 = await retrieval.retrieveCourseChunks({ userId: U1, moduleId: MOD, query: "elasticity", topicIds: [t2!.id], limit: 20 })
      expect(inT2.length).toBeGreaterThan(0)
      const t2Chunks = (await retrieval.getTopicChunks(U1, t2!.id)).map((c) => c.chunkId)
      for (const hit of inT2) expect(t2Chunks).toContain(hit.chunkId)
      const inT1 = await retrieval.retrieveCourseChunks({ userId: U1, moduleId: MOD, query: "elasticity", topicIds: [t1!.id], limit: 20 })
      for (const hit of inT1) expect(t2Chunks).not.toContain(hit.chunkId)
      expect(await retrieval.retrieveCourseChunks({ userId: U1, moduleId: MOD, query: "elasticity", materialIds: [] })).toEqual([])
      // The course was detected as English: "purchasing" finds "purchase" through English stemming.
      expect(await retrieval.getCourseTextConfig(MOD)).toBe("english")
      const stem = await retrieval.retrieveCourseChunks({ userId: U1, moduleId: MOD, query: "buyers purchasing", limit: 3 })
      expect(stem[0]?.chunkId).toBe("k1a-m1-c1")
    })

    it("getTopicChunks is empty for another user's topic; list and sample are scoped and ordered", async () => {
      await runPipeline()
      const [t1] = await topics()
      expect(await retrieval.getTopicChunks(U2, t1!.id)).toEqual([])
      const all = await retrieval.listCourseChunks(U1, MOD)
      expect(all.map((c) => c.chunkId)).toEqual(
        ["k1a-m1-c1", "k1a-m1-c2", "k1a-m1-c3", "k1a-m2-c1", "k1a-m2-c2", "k1a-m2-c3", "k1a-m2-c4", "k1a-m3-c1"]
      )
      expect(await retrieval.listCourseChunks(U2, MOD)).toEqual([])
      const sample = await retrieval.sampleCourseChunks(U1, MOD, 3)
      expect(sample).toHaveLength(3)
      // Evenly spread over the reading order: ids ascend, first third / middle / last third.
      expect(sample.map((c) => c.chunkId)).toEqual(["k1a-m1-c2", "k1a-m2-c2", "k1a-m2-c4"])
      expect(await retrieval.sampleCourseChunks(U1, MOD, 100)).toHaveLength(8)
    })
  })

  // ---- Pipeline ------------------------------------------------------------------

  describe("course knowledge pipeline", () => {
    it("builds topics, elements and source refs as one job and reports per-topic progress", async () => {
      const id = await runPipeline()
      const j = (await job(id))!
      expect(j.status).toBe("completed")
      expect(j.progress).toMatchObject({ stage: "done" })
      expect(j.progress!.done).toBe(j.progress!.total)
      expect(j.usage!.inputTokens).toBeGreaterThan(0)
      expect(j.usage!.calls).toBeGreaterThan(4)
      expect(j.promptVersion).toBe("F02@1")
      const params = j.inputRef.params as { topics: { title: string; state: string; ready?: number }[] }
      expect(params.topics.map((t) => [t.title, t.state])).toEqual([
        ["Demand, supply and equilibrium", "done"],
        ["Price elasticity of demand", "done"],
        ["Consumer and producer surplus", "done"],
      ])
      // The thin topic yields no elements: nothing is invented for it.
      expect(params.topics.map((t) => t.ready)).toEqual([4, 5, 0])

      // F04 ran first: profile and language are stored.
      const mod = await db.query.studyModule.findFirst({ where: d.eq(s.studyModule.id, MOD) })
      expect(mod!.language).toBe("en")
      expect(mod!.profile!.knowledgeMix).toBeTruthy()

      const ts = await topics()
      expect(ts.map((t) => [t.title, t.status, t.sortOrder])).toEqual([
        ["Demand, supply and equilibrium", "ok", 0],
        ["Price elasticity of demand", "ok", 1],
        ["Consumer and producer surplus", "thin", 2],
      ])
      expect(ts[1]!.prerequisites).toEqual([ts[0]!.id])
      expect(ts[1]!.effortLearnMin).toBeGreaterThan(0)
      const links = await db.select().from(s.topicChunk).where(d.eq(s.topicChunk.topicId, ts[1]!.id)).orderBy(d.asc(s.topicChunk.position))
      expect(links.map((l) => l.chunkId)).toEqual(["k1a-m2-c1", "k1a-m2-c2", "k1a-m2-c3", "k1a-m2-c4"])

      const els = await elements()
      expect(els).toHaveLength(9)
      expect(new Set(els.map((e) => e.status))).toEqual(new Set(["ready"]))
      for (const el of els) {
        expect(el.origin).toBe("generated")
        expect(el.promptVersion).toBe("F03@1")
        expect((el.details as { verification?: string }).verification).toBe("verified")
        const refs = await db.select().from(s.sourceRef).where(d.and(d.eq(s.sourceRef.ownerType, "knowledge_element"), d.eq(s.sourceRef.ownerId, el.id)))
        expect(refs.length).toBeGreaterThan(0)
        for (const r of refs) {
          expect(r.chunkId).toMatch(/^k1a-/)
          expect(r.locator?.label).toBeTruthy()
          expect(r.materialName).toMatch(/Lecture/)
          expect(r.userId).toBe(U1)
          expect(r.moduleId).toBe(MOD)
        }
      }
      // Prerequisites between elements were resolved from titles.
      const eq = els.find((e) => e.title === "Market equilibrium")!
      const law = els.find((e) => e.title === "Law of demand")!
      expect(eq.prerequisites).toContain(law.id)
    })

    it("a second run is idempotent: same topic and element ids, no new rows, nothing recomputed", async () => {
      await runPipeline()
      const before = { t: await topics(), e: await elements() }
      const refsBefore = (await db.select().from(s.sourceRef).where(d.eq(s.sourceRef.moduleId, MOD))).length
      expect(refsBefore).toBeGreaterThanOrEqual(9)
      const callsBefore = fake.calls.length
      const id2 = await runPipeline()
      const j2 = (await job(id2))!
      expect(j2.status).toBe("completed")
      expect((await topics()).map((t) => t.id)).toEqual(before.t.map((t) => t.id))
      expect((await elements()).map((e) => e.id)).toEqual(before.e.map((e) => e.id))
      // F03 was skipped for every topic (unchanged input); only F04 and F02 ran again (both cached here).
      expect((j2.inputRef.params as { topics: { state: string }[] }).topics.map((t) => t.state)).toEqual(["skipped", "skipped", "skipped"])
      expect(fake.calls.length).toBe(callsBefore) // the gateway cache answered F04 and F02
      // A forced run re-extracts and still keeps the ids.
      await runPipeline({ force: true })
      expect((await elements()).map((e) => e.id)).toEqual(before.e.map((e) => e.id))
      expect((await elements()).every((e) => e.status === "ready")).toBe(true)
      // Source refs were replaced, not piled up.
      expect(await db.select().from(s.sourceRef).where(d.eq(s.sourceRef.moduleId, MOD))).toHaveLength(refsBefore)
    })

    it("keeps learner edits across a rebuild: rename, order, not relevant, deleted, merged", async () => {
      await runPipeline()
      const [t1, t2, t3] = await topics()
      expect(await edits.patchTopic(U1, t2!.id, { title: "Elasticity (my notes)" })).toEqual({ ok: true })
      expect(await edits.patchTopic(U1, t2!.id, { position: 0 })).toEqual({ ok: true })
      expect(await edits.patchTopic(U1, t3!.id, { deleted: true })).toEqual({ ok: true })
      // The learner also marks the first topic as not relevant.
      expect(await edits.patchTopic(U1, t1!.id, { relevant: false })).toEqual({ ok: true })

      // A rebuild with a different model answer (a new topic appears, the others are re-ordered by the model).
      cache.setLlmCacheStore(cache.createLruCache()) // the gateway would answer identical prompts from its cache
      fake = fakeLib.createFakeModel({
        course: golden.economicsCourse,
        map: (out) => ({
          topics: [
            { key: "n", title: "Brand new topic", summary: "", parentKey: null, prerequisiteKeys: [], weight: 3, chunks: ["C1"], thin: false },
            ...out.topics.slice().reverse(),
          ],
        }),
      })
      vi.mocked(provider.callStructured).mockImplementation(async (call) => fake.respond(call))
      vi.mocked(provider.callText).mockImplementation(async (call) => fake.respond(call))
      await runPipeline()

      const after = await topics()
      const byId = new Map(after.map((t) => [t.id, t]))
      expect(byId.get(t2!.id)!.title).toBe("Elasticity (my notes)") // rename kept, same id
      expect(byId.get(t2!.id)!.edited).toEqual(expect.arrayContaining(["title", "order"]))
      expect(byId.get(t1!.id)!.learnerState).toBe("not_relevant")
      expect(byId.get(t3!.id)!.learnerState).toBe("deleted") // tombstone: not recreated, not duplicated
      expect(after.filter((t) => t.titleKey === "consumer and producer surplus")).toHaveLength(1)
      // The learner's order wins over the model's reversed order: among the carried topics the
      // renamed one is still first. The new topic goes where the model put it (at the start).
      const live = after.filter((t) => t.learnerState !== "deleted")
      expect(live.map((t) => t.title)).toEqual(["Brand new topic", "Elasticity (my notes)", "Demand, supply and equilibrium"])
      expect(live.slice(1).map((t) => t.id)).toEqual([t2!.id, t1!.id])
      // Prerequisites are rewritten from the new run and never name the deleted topic.
      for (const t of live) expect(t.prerequisites).not.toContain(t3!.id)
      // Not relevant topics are skipped by F03; their elements stay.
      const j = await db.query.aiJob.findMany({ where: d.eq(s.aiJob.moduleId, MOD), orderBy: d.desc(s.aiJob.createdAt) })
      const states = (j[0]!.inputRef.params as { topics: { id: string }[] }).topics.map((t) => t.id)
      expect(states).not.toContain(t1!.id)
      expect(states).toContain(t2!.id)
      expect(await elements(d.eq(s.knowledgeElement.topicId, t1!.id))).toHaveLength(4)
    })

    it("a merge folds elements and chunks into the target and survives a rebuild", async () => {
      await runPipeline()
      const [t1, t2] = await topics()
      expect(await edits.patchTopic(U1, t1!.id, { mergeInto: t2!.id })).toEqual({ ok: true })
      expect((await elements(d.eq(s.knowledgeElement.topicId, t2!.id))).length).toBe(9)
      expect((await retrieval.getTopicChunks(U1, t2!.id)).length).toBe(7)
      await runPipeline()
      const after = await topics()
      const merged = after.find((t) => t.id === t1!.id)!
      expect(merged.mergedIntoId).toBe(t2!.id)
      expect(merged.learnerState).toBe("deleted")
      expect(after.filter((t) => t.titleKey === merged.titleKey)).toHaveLength(1)
      // The elements that moved are still rows of the target (none deleted); F03 ran again for the target
      // because its material grew, and the scripted model only knows the target's own five elements.
      expect((await elements(d.eq(s.knowledgeElement.topicId, t2!.id))).length).toBe(9)
    })

    it("retires a vanished element and keeps its memory state; legacy and manual elements are never touched", async () => {
      await runPipeline()
      const [, t2] = await topics()
      const target = (await elements(d.eq(s.knowledgeElement.title, "Determinants of elasticity")))[0]!
      await db.insert(s.memoryState).values({ userId: U1, knowledgeElementId: target.id, reps: 3, stability: 12 })
      const legacy = (
        await db
          .insert(s.knowledgeElement)
          .values({ userId: U1, moduleId: MOD, topicId: t2!.id, type: "fact", title: "Old card front", statement: "Old card back", origin: "legacy", status: "ready" })
          .returning()
      )[0]!
      const manual = (
        await db
          .insert(s.knowledgeElement)
          .values({ userId: U1, moduleId: MOD, topicId: t2!.id, type: "concept", title: "My own note", statement: "Written by me", origin: "manual", status: "ready" })
          .returning()
      )[0]!

      // The model now omits "Determinants of elasticity".
      cache.setLlmCacheStore(cache.createLruCache())
      useFake({
        elements: (_t, out) => ({ elements: out.elements.filter((e) => e.title !== "Determinants of elasticity") }),
      })
      handlers.knowledgeDeps.extract = { embed: null }
      await runPipeline({ force: true })

      const retired = (await elements(d.eq(s.knowledgeElement.id, target.id)))[0]!
      expect(retired.status).toBe("retired")
      expect(await db.select().from(s.memoryState).where(d.eq(s.memoryState.knowledgeElementId, target.id))).toHaveLength(1)
      expect(await db.select().from(s.sourceRef).where(d.eq(s.sourceRef.ownerId, target.id))).not.toHaveLength(0)
      for (const row of [legacy, manual]) {
        const now = (await elements(d.eq(s.knowledgeElement.id, row.id)))[0]!
        expect(now.status).toBe("ready")
        expect(now.title).toBe(row.title)
        expect(now.statement).toBe(row.statement)
      }
      // The element comes back with the same id when the model produces it again.
      cache.setLlmCacheStore(cache.createLruCache())
      useFake()
      await runPipeline({ force: true })
      const back = (await elements(d.eq(s.knowledgeElement.id, target.id)))[0]!
      expect(back.status).toBe("ready")
      expect(await db.select().from(s.memoryState).where(d.eq(s.memoryState.knowledgeElementId, target.id))).toHaveLength(1)
    })

    it("an element that fails the grounding check never becomes ready; the others do", async () => {
      useFake({ grounding: (i) => (i.statement.includes("Law of demand") || i.statement.includes("quantity demanded falls") ? "unsupported" : "supported") })
      await runPipeline()
      const bad = (await elements(d.eq(s.knowledgeElement.title, "Law of demand")))[0]!
      expect(bad.status).toBe("draft")
      expect((bad.details as { rejected?: { stage: string } }).rejected?.stage).toBe("grounding")
      expect((await elements(d.eq(s.knowledgeElement.status, "ready"))).length).toBe(8)
      // The draft is not visible through the read API.
      const [t1] = await topics()
      const detail = await queries.getTopicDetail(U1, t1!.id)
      expect(detail!.elements.map((e) => e.title)).not.toContain("Law of demand")
      expect(detail!.topic.elements.drafts).toBe(1)
    })

    it("a fabricated element (invented number) is rejected before anything is written", async () => {
      useFake({
        elements: (_t, out) => ({
          elements: [
            ...out.elements,
            { ...out.elements[0]!, title: "Invented", statement: "Price elasticity of demand equals 7.3 in the percentage change of price.", sources: [{ chunk: "C1", quote: "" }] },
          ],
        }),
      })
      await runPipeline()
      expect(await elements(d.eq(s.knowledgeElement.title, "Invented"))).toHaveLength(0)
    })

    it("small-model mode skips the grounding check and marks elements unverified", async () => {
      h.small = true
      useFake({ grounding: () => "unsupported" }) // would reject everything if it ran
      handlers.knowledgeDeps.extract = { embed: null, smallModelMode: async () => true }
      await runPipeline()
      const els = await elements()
      expect(els.filter((e) => e.status === "ready")).toHaveLength(9)
      expect(els.every((e) => (e.details as { verification?: string }).verification === "unverified")).toBe(true)
      expect(fake.count("grounding")).toBe(0)
      const [t2] = (await topics()).slice(1)
      expect((await queries.getTopicDetail(U1, t2!.id))!.topic.elements.unverified).toBe(5)
    })

    it("de-duplicates new elements against the course by title and by embedding similarity", async () => {
      await runPipeline()
      const [t1, t2] = await topics()
      const chunks = (await retrieval.getTopicChunks(U1, t2!.id)).map((c) => ({
        id: c.chunkId, text: c.text, materialId: c.materialId, materialName: c.materialName, locator: c.locator, headingPath: c.headingPath,
      }))
      const cand = (title: string, statement: string) => ({
        type: "fact" as const, title, titleKey: title.toLowerCase(), statement, details: {}, prerequisiteTitles: [], difficulty: 2,
        sources: [{ chunkId: chunks[3]!.id, materialId: chunks[3]!.materialId, quote: "" }], overlap: 1,
      })
      // Same title as an element of ANOTHER topic; and a reworded one whose vector is (almost) identical to an existing element.
      const existing = (await elements(d.eq(s.knowledgeElement.title, "Elasticity and total revenue")))[0]!
      await db.update(s.knowledgeElement).set({ embedding: [1, 0, 0], embeddingModel: "fake:e" }).where(d.eq(s.knowledgeElement.id, existing.id))
      const embed = async (texts: string[]) => ({
        vectors: texts.map((t) => (t.startsWith("Revenue effect") ? [0.99, 0.05, 0] : [0, 1, 0])),
        model: "fake:e",
      })
      const res = await sync.syncTopicElements({
        userId: U1, moduleId: MOD, topicId: t2!.id, chunks,
        candidates: [
          cand("Law of demand", "If demand is elastic, a price increase lowers total revenue."),
          cand("Revenue effect", "If demand is inelastic, a price increase raises total revenue."),
          cand("A genuinely new fact", "Firms need to know the elasticity before they change prices."),
        ],
        screenedOut: [], promptVersion: "F03@1", checker: ground.skipGroundingChecker, embed, ctx: { userId: U1, moduleId: MOD },
      })
      expect(res.ok).toBe(true)
      expect(res.report.rejected.map((r) => [r.title, r.stage])).toEqual([["Law of demand", "duplicate"], ["Revenue effect", "duplicate"]])
      expect(res.report.created).toBe(1)
      expect((await elements(d.eq(s.knowledgeElement.title, "A genuinely new fact")))[0]!.status).toBe("ready")
      // The existing elements of t2 the model "did not produce" are retired only because candidates were given; the dup claimed one:
      expect((await elements(d.eq(s.knowledgeElement.id, existing.id)))[0]!.status).toBe("ready")
      void t1
    })

    it("a citation to a chunk of another course is rejected (stage: source)", async () => {
      await runPipeline()
      const [, t2] = await topics()
      const own = (await retrieval.getTopicChunks(U1, t2!.id))[0]!
      const foreign = "k1c-m2-c1"
      const res = await sync.syncTopicElements({
        userId: U1, moduleId: MOD, topicId: t2!.id,
        chunks: [{ id: own.chunkId, text: own.text, materialId: own.materialId, materialName: own.materialName, locator: own.locator, headingPath: own.headingPath },
          { id: foreign, text: own.text, materialId: "k1c-m2", materialName: "x", locator: null, headingPath: null }],
        candidates: [{ type: "fact", title: "Smuggled", titleKey: "smuggled", statement: own.text.slice(0, 80), details: {}, prerequisiteTitles: [], difficulty: 1,
          sources: [{ chunkId: foreign, materialId: "k1c-m2", quote: "" }], overlap: 1 }],
        screenedOut: [], promptVersion: "F03@1", checker: ground.skipGroundingChecker, embed: null, ctx: { userId: U1, moduleId: MOD },
      })
      expect(res.report.rejected).toEqual([{ title: "Smuggled", stage: "source", reason: "no cited chunk belongs to this course" }])
      expect(await elements(d.eq(s.knowledgeElement.title, "Smuggled"))).toHaveLength(0)
    })
  })

  // ---- Job runner -------------------------------------------------------------------

  describe("job runner", () => {
    it("resumes after a simulated crash without redoing finished work", async () => {
      // The worker dies inside the grounding check of the second topic (an exception no step handles).
      let crashed = false
      let checks = 0
      handlers.knowledgeDeps.extract = {
        embed: null,
        checker: {
          async check(items, ctx) {
            if (!crashed && ++checks === 2) {
              crashed = true
              throw new Error("worker killed")
            }
            return ground.gatewayGroundingChecker.check(items, ctx)
          },
        },
      }
      const started = await orchestrate.startCourseKnowledgeJob({ userId: U1, moduleId: MOD }, noHeartbeat)
      if (!started.ok) throw new Error("not started")
      await expect(jobs.runAiJob(started.jobId, noHeartbeat)).rejects.toThrow("worker killed")
      const mid = (await job(started.jobId))!
      expect(mid.status).toBe("running") // left for pg-boss to retry; the dead letter would end it
      expect(mid.error).toContain("worker killed")
      const mapCalls = fake.count("map")
      // Topic 1 is done; topic 2 left drafts behind that are not visible.
      expect((await elements(d.eq(s.knowledgeElement.status, "ready"))).length).toBe(4)
      expect((await elements(d.eq(s.knowledgeElement.status, "draft"))).length).toBe(5)

      // A retry while the heartbeat is fresh must not run in parallel.
      await expect(jobs.runAiJob(started.jobId, { ...noHeartbeat, staleMs: 60_000 })).rejects.toBeInstanceOf(jobs.JobBusyError)
      // Once the heartbeat is stale, the retry takes over and continues.
      await jobs.runAiJob(started.jobId, { ...noHeartbeat, staleMs: 0 })
      const end = (await job(started.jobId))!
      expect(end.status).toBe("completed")
      expect(end.error).toBeNull()
      expect(fake.count("map")).toBe(mapCalls) // F02 was not redone
      expect(await elements(d.eq(s.knowledgeElement.status, "ready"))).toHaveLength(9)
      expect(await elements()).toHaveLength(9) // the drafts were promoted, not duplicated
    })

    it("a provider error on one topic fails the job at the end but keeps the other topics; a rerun only does the failed one", async () => {
      let failures = 0
      useFake({
        failOnCall: (_i, kind) => (kind === "elements" && failures++ === 1 ? new Error("provider down") : null),
      })
      const id = await runPipeline()
      const j = (await job(id))!
      expect(j.status).toBe("failed")
      expect(j.error).toMatch(/1 of 3 topics could not be processed/)
      const params = j.inputRef.params as { topics: { state: string }[] }
      expect(params.topics.map((t) => t.state)).toEqual(["done", "failed", "done"])
      const callsAfterFirst = fake.count("elements")
      const id2 = await runPipeline()
      expect((await job(id2))!.status).toBe("completed")
      expect(fake.count("elements") - callsAfterFirst).toBe(1) // only the failed topic was extracted again
      expect(await elements(d.eq(s.knowledgeElement.status, "ready"))).toHaveLength(9)
    })

    it("joins a running job with the same dedupe key instead of starting another", async () => {
      const a = await orchestrate.startCourseKnowledgeJob({ userId: U1, moduleId: MOD }, noHeartbeat)
      const b = await orchestrate.startCourseKnowledgeJob({ userId: U1, moduleId: MOD }, noHeartbeat)
      if (!a.ok || !b.ok) throw new Error("not started")
      expect(b.jobId).toBe(a.jobId)
      expect(b.joined).toBe(true)
      expect(await db.select().from(s.aiJob).where(d.eq(s.aiJob.moduleId, MOD))).toHaveLength(1)
      await jobs.runAiJob(a.jobId, noHeartbeat)
      // Finished: the key is free again.
      const c = await orchestrate.startCourseKnowledgeJob({ userId: U1, moduleId: MOD }, noHeartbeat)
      expect(c.ok && c.jobId).not.toBe(a.jobId)
    })

    it("pauses on a budget stop (not failed), keeps its progress and continues on resume", async () => {
      // Let F04, F02 and the first topic go through, then the budget is gone.
      const real = vi.mocked(provider.callStructured).getMockImplementation()!
      let n = 0
      vi.mocked(provider.callStructured).mockImplementation(async (call) => {
        n++
        if (n === 4) h.budget = { kind: "budget_exceeded", scope: "daily", message: "daily AI budget used up" }
        return real(call)
      })
      const id = await runPipeline()
      const paused = (await job(id))!
      expect(paused.status).toBe("paused")
      expect(paused.error).toContain("daily AI budget")
      expect(paused.progress).toMatchObject({ stage: "paused_budget", detail: { scope: "daily" } })
      expect(paused.finishedAt).toBeNull()
      const midTopics = (paused.inputRef.params as { topics: { state: string }[] }).topics.map((t) => t.state)
      expect(midTopics).toContain("done")
      expect(midTopics).toContain("pending")

      // While paused nothing runs; resuming (after the budget is back) continues.
      await jobs.runAiJob(id, noHeartbeat)
      expect((await job(id))!.status).toBe("paused")
      h.budget = null
      expect(await jobs.resumeAiJob(U1, id, noHeartbeat)).toBe(true)
      expect(await jobs.resumeAiJob(U2, id, noHeartbeat)).toBe(false)
      await jobs.runAiJob(id, noHeartbeat)
      const end = (await job(id))!
      expect(end.status).toBe("completed")
      expect(fake.count("map")).toBe(1)
      expect(await elements(d.eq(s.knowledgeElement.status, "ready"))).toHaveLength(9)
    })

    it("a second start of a paused course job resumes it instead of creating a new one", async () => {
      h.budget = { kind: "budget_exceeded", scope: "daily", message: "daily AI budget used up" }
      const id = await runPipeline()
      expect((await job(id))!.status).toBe("paused")
      h.budget = null
      const again = await orchestrate.startCourseKnowledgeJob({ userId: U1, moduleId: MOD }, noHeartbeat)
      expect(again.ok && again.jobId).toBe(id)
      expect(again.ok && again.resumed).toBe(true)
      expect((await job(id))!.status).toBe("queued")
    })

    it("can be canceled and then stops at the next checkpoint", async () => {
      const started = await orchestrate.startCourseKnowledgeJob({ userId: U1, moduleId: MOD }, noHeartbeat)
      if (!started.ok) throw new Error("x")
      expect(await jobs.cancelAiJob(U2, started.jobId)).toBe(false)
      expect(await jobs.cancelAiJob(U1, started.jobId)).toBe(true)
      await jobs.runAiJob(started.jobId, noHeartbeat) // canceled: a no-op
      expect((await job(started.jobId))!.status).toBe("canceled")
      expect(fake.calls).toHaveLength(0)

      // Canceled while running: the handler stops at its next checkpoint and the state stays canceled.
      const real = vi.mocked(provider.callStructured).getMockImplementation()!
      let n = 0
      vi.mocked(provider.callStructured).mockImplementation(async (call) => {
        if (++n === 3) await jobs.cancelAiJob(U1, (await db.query.aiJob.findFirst({ where: d.and(d.eq(s.aiJob.moduleId, MOD), d.eq(s.aiJob.status, "running")) }))!.id)
        return real(call)
      })
      const id = await runPipeline()
      expect((await job(id))!.status).toBe("canceled")
    })

    it("is unavailable (and creates no job) when no model is configured", async () => {
      h.tierOk = false
      const res = await orchestrate.startCourseKnowledgeJob({ userId: U1, moduleId: MOD }, noHeartbeat)
      expect(res).toMatchObject({ ok: false, error: { kind: "unavailable", reason: "no_model" } })
      expect(await db.select().from(s.aiJob).where(d.eq(s.aiJob.moduleId, MOD))).toHaveLength(0)
    })

    it("fails (not hangs) when the model cannot produce a topic map", async () => {
      vi.mocked(provider.callStructured).mockResolvedValue({ text: "", object: { topics: 1 }, usage: { inputTokens: 5, outputTokens: 5 } })
      vi.mocked(provider.callText).mockResolvedValue({ text: "garbage", usage: { inputTokens: 5, outputTokens: 5 } })
      const id = await runPipeline()
      const j = (await job(id))!
      expect(j.status).toBe("failed")
      expect(j.error).toBeTruthy()
      expect(j.finishedAt).not.toBeNull()
      expect(j.usage!.calls).toBeGreaterThan(0) // the failed attempts are accounted for
    })

    it("the dead letter fails a stale job and leaves a live one alone", async () => {
      const [a] = await db.insert(s.aiJob).values({ userId: U1, moduleId: MOD, function: "F02", inputRef: { kind: "module", ids: [MOD] }, status: "running", updatedAt: new Date(Date.now() - 10 * 60_000) }).returning()
      const [b] = await db.insert(s.aiJob).values({ userId: U1, moduleId: MOD, function: "F02", inputRef: { kind: "module", ids: [MOD] }, status: "running" }).returning()
      // updatedAt has $onUpdate only on UPDATE, so the insert above kept the explicit/default value.
      expect(await jobs.failStuckAiJob(a!.id)).toBe(true)
      expect(await jobs.failStuckAiJob(b!.id)).toBe(false)
      expect((await job(a!.id))!.status).toBe("failed")
      expect((await job(b!.id))!.status).toBe("running")
    })

    it("waits for the re-indexing of old chunks first (deferred), then continues", async () => {
      // A 1.x course: chunks without heading path.
      const MOD_OLD = "k1-mod-old"
      await db.insert(s.studyModule).values({ id: MOD_OLD, semesterId: `${U1}-sem`, name: "Old", status: "active", sortOrder: 5 })
      await seedChunks(U1, MOD_OLD, golden.economicsCourse, "k1o", { v2: false })
      let reingestJob = ""
      handlers.knowledgeDeps.reingest = vi.fn(async ({ userId, moduleId }) => {
        const [row] = await db.insert(s.aiJob).values({ userId, moduleId, function: "F01", inputRef: { kind: "module", ids: [moduleId ?? ""] }, status: "running" }).returning()
        reingestJob = row!.id
        return { jobId: row!.id, joined: false }
      })
      try {
        const enqueue = vi.fn(async () => "boss" as string | null)
        const deps = { heartbeatMs: 0, enqueue }
        const started = await orchestrate.startCourseKnowledgeJob({ userId: U1, moduleId: MOD_OLD }, deps)
        if (!started.ok) throw new Error("x")
        await jobs.runAiJob(started.jobId, deps)
        const waiting = (await job(started.jobId))!
        expect(waiting.status).toBe("queued") // deferred: no worker is blocked while the re-indexing runs
        expect(waiting.progress).toMatchObject({ stage: "waiting_for_reindex" })
        expect(enqueue).toHaveBeenLastCalledWith(started.jobId, expect.objectContaining({ startAfterSeconds: 20 }))
        expect(handlers.knowledgeDeps.reingest).toHaveBeenCalledTimes(1)
        expect(fake.calls).toHaveLength(0) // nothing is generated from chunks without locators

        // The re-indexing finishes: chunks now have heading paths. The pipeline continues and does not start a second one.
        await db.update(s.aiJob).set({ status: "completed" }).where(d.eq(s.aiJob.id, reingestJob))
        await db.execute(d.sql`UPDATE material_chunk SET heading_path = '["H"]'::jsonb WHERE id LIKE 'k1o-%'`)
        await jobs.runAiJob(started.jobId, deps)
        expect((await job(started.jobId))!.status).toBe("completed")
        expect(handlers.knowledgeDeps.reingest).toHaveBeenCalledTimes(1)
        expect(fake.count("map")).toBe(1)
      } finally {
        await db.delete(s.studyModule).where(d.eq(s.studyModule.id, MOD_OLD))
      }
    })

    it("pauses (not fails) when the re-indexing stopped on the monthly cap", async () => {
      const MOD_OLD = "k1-mod-old2"
      await db.insert(s.studyModule).values({ id: MOD_OLD, semesterId: `${U1}-sem`, name: "Old2", status: "active", sortOrder: 6 })
      await seedChunks(U1, MOD_OLD, golden.economicsCourse, "k1p", { v2: false })
      handlers.knowledgeDeps.reingest = vi.fn(async ({ userId, moduleId }) => {
        const [row] = await db.insert(s.aiJob).values({ userId, moduleId, function: "F01", inputRef: { kind: "module", ids: [moduleId ?? ""] }, status: "failed", error: "Monthly AI usage limit reached" }).returning()
        return { jobId: row!.id, joined: false }
      })
      h.over = true
      try {
        const started = await orchestrate.startCourseKnowledgeJob({ userId: U1, moduleId: MOD_OLD }, noHeartbeat)
        if (!started.ok) throw new Error("x")
        await jobs.runAiJob(started.jobId, noHeartbeat)
        expect((await job(started.jobId))!.status).toBe("paused")
      } finally {
        await db.delete(s.studyModule).where(d.eq(s.studyModule.id, MOD_OLD))
      }
    })
  })

  // ---- Read API and edits ----------------------------------------------------------------

  describe("read API and topic edits", () => {
    it("returns the topic map with counts by type, thin flags and source labels", async () => {
      await runPipeline()
      const map = await queries.getTopicMap(U1, MOD)
      expect(map.thinCount).toBe(1)
      expect(map.version).toBeGreaterThan(0)
      const [t1, t2, t3] = map.topics
      expect(t2!.elements.total).toBe(5)
      expect(t2!.elements.byType).toEqual({ principle: 2, fact: 1, procedure: 1, concept: 1 })
      expect(t2!.chunkCount).toBe(4)
      expect(t2!.sources).toEqual([
        expect.objectContaining({ materialName: "Lecture 2 - Elasticity.pdf", chunkCount: 4, locators: ["p. 1", "p. 2", "p. 3", "p. 4"] }),
      ])
      expect(t3!.thin).toBe(true)
      expect(t3!.elements.total).toBe(0)
      expect(t2!.prerequisites).toEqual([t1!.id])
      expect(t2!.readinessPlaceholder).toBeNull()
      expect(await queries.getTopicMap(U2, MOD)).toMatchObject({ topics: [] })
    })

    it("returns a topic with its elements and the source labels of each", async () => {
      await runPipeline()
      const t2 = (await queries.getTopicMap(U1, MOD)).topics[1]!
      const detail = (await queries.getTopicDetail(U1, t2.id))!
      expect(detail.elements).toHaveLength(5)
      expect(detail.prerequisiteTopics.map((t) => t.title)).toEqual(["Demand, supply and equilibrium"])
      const el = detail.elements.find((e) => e.title === "Calculating elasticity from a price change")!
      expect(el.sources).toEqual([
        expect.objectContaining({ materialName: "Lecture 2 - Elasticity.pdf", locator: "p. 2" }),
      ])
      expect(el.sources[0]!.quote).toMatch(/cinema ticket/)
      expect(el.verified).toBe(true)
      expect(await queries.getTopicDetail(U2, t2.id)).toBeNull()
    })

    it("edits: rename, parent cycle check, position, relevance, delete retires elements, other users get not_found", async () => {
      await runPipeline()
      const [t1, t2, t3] = await topics()
      expect(await edits.patchTopic(U2, t1!.id, { title: "x" })).toEqual({ ok: false, error: "not_found" })
      expect(await edits.patchTopic(U1, t1!.id, { title: "  " })).toEqual({ ok: false, error: "invalid_title" })
      expect(await edits.patchTopic(U1, t2!.id, { parentId: t1!.id })).toEqual({ ok: true })
      expect(await edits.patchTopic(U1, t1!.id, { parentId: t2!.id })).toEqual({ ok: false, error: "invalid_parent" })
      expect(await edits.patchTopic(U1, t1!.id, { position: 99 })).toEqual({ ok: false, error: "invalid_position" })
      expect(await edits.patchTopic(U1, t3!.id, { position: 0 })).toEqual({ ok: true })
      expect((await topics()).map((t) => t.id)).toEqual([t3!.id, t1!.id, t2!.id])
      expect(await edits.reorderTopics(U1, MOD, [t2!.id, t3!.id, t1!.id])).toEqual({ ok: true })
      expect((await topics()).map((t) => t.id)).toEqual([t2!.id, t3!.id, t1!.id])
      expect(await edits.reorderTopics(U1, MOD, [t2!.id, "nope"])).toEqual({ ok: false, error: "invalid_position" })

      expect(await edits.patchTopic(U1, t1!.id, { deleted: true })).toEqual({ ok: true })
      expect((await elements(d.eq(s.knowledgeElement.topicId, t1!.id))).every((e) => e.status === "retired")).toBe(true)
      expect((await queries.getTopicMap(U1, MOD)).topics.map((t) => t.id)).not.toContain(t1!.id)
      expect((await topics()).find((t) => t.id === t2!.id)!.parentId).toBeNull() // child of the deleted topic is detached
      expect(await edits.patchTopic(U1, t1!.id, { title: "x" })).toEqual({ ok: false, error: "not_found" })
      expect(await edits.patchTopic(U1, t1!.id, { deleted: false })).toEqual({ ok: true })
      expect((await queries.getTopicMap(U1, MOD)).topics.map((t) => t.id)).toContain(t1!.id)
    })

    it("the 1.x outline path keeps F02's links, prerequisites and the learner's edits", async () => {
      await runPipeline()
      const [t1, t2, t3] = await topics()
      await edits.patchTopic(U1, t2!.id, { title: "Mine" })
      await db.insert(s.knowledgeElement).values({ userId: U1, moduleId: MOD, topicId: t3!.id, type: "fact", title: "Kept", statement: "Kept", origin: "manual", status: "ready" })
      const outline = await import("@/lib/ai/generation/outline")
      const out = await outline.saveOutline({
        userId: U1,
        moduleId: MOD,
        mode: "legacy",
        fingerprint: "legacy",
        topics: [
          { key: "a", title: "Demand, supply and equilibrium", summary: "new summary", weight: 4, sourceMaterialIds: [] },
          { key: "b", title: "Price elasticity of demand", summary: "x", weight: 4, sourceMaterialIds: [] },
        ],
      })
      expect(out.carried).toBe(2)
      const after = await topics()
      expect(after.find((t) => t.id === t2!.id)!.title).toBe("Mine")
      expect(after.find((t) => t.id === t2!.id)!.prerequisites).toEqual([t1!.id])
      expect(await db.select().from(s.topicChunk).where(d.eq(s.topicChunk.topicId, t2!.id))).toHaveLength(4)
      // The topic the 1.x run did not produce keeps its elements, marked thin (nothing is orphaned).
      expect(out.retained).toBe(1)
      expect(await outline.getModuleTopics(MOD)).toHaveLength(3)
    })
  })

  // ---- Job API ----------------------------------------------------------------------------

  describe("job API", () => {
    it("GET /api/jobs/[id] is owner-scoped", async () => {
      const id = await runPipeline()
      const { GET } = await import("@/app/api/jobs/[id]/route")
      const ok = await GET(new Request("http://x/api/jobs/" + id), { params: Promise.resolve({ id }) })
      expect(ok.status).toBe(200)
      const body = await ok.json()
      expect(body).toMatchObject({ id, status: "completed", function: "F02", paused: false, progress: { stage: "done" } })
      expect(body.topics).toHaveLength(3)
      h.session = { user: { id: U2 } }
      expect((await GET(new Request("http://x"), { params: Promise.resolve({ id }) })).status).toBe(404)
      h.session = null
      expect((await GET(new Request("http://x"), { params: Promise.resolve({ id }) })).status).toBe(401)
    })

    it("GET /api/jobs/stream emits the job and its progress, filters by module and user, and closes on abort", async () => {
      const started = await orchestrate.startCourseKnowledgeJob({ userId: U1, moduleId: MOD }, noHeartbeat)
      if (!started.ok) throw new Error("x")
      const other = (await db.insert(s.aiJob).values({ userId: U2, moduleId: MOD_C, function: "F02", inputRef: { kind: "module", ids: [MOD_C] }, status: "running" }).returning())[0]!
      const { GET } = await import("@/app/api/jobs/stream/route")
      const controller = new AbortController()
      const res = await GET(new Request(`http://x/api/jobs/stream?moduleId=${MOD}`, { signal: controller.signal }))
      expect(res.headers.get("content-type")).toContain("text/event-stream")
      const reader = res.body!.getReader()
      const decoder = new TextDecoder()
      let text = ""
      const readUntil = async (pattern: RegExp) => {
        for (let i = 0; i < 20 && !pattern.test(text); i++) {
          const { value, done } = await reader.read()
          if (done) break
          text += decoder.decode(value)
        }
      }
      await readUntil(/event: job/)
      expect(text).toContain("retry: 3000")
      expect(text).toContain(started.jobId)
      expect(text).toContain('"status":"queued"')
      expect(text).not.toContain(other.id) // another user's job and another course never appear

      // Progress: the job runs while the stream is open and the new state arrives as another event.
      void jobs.runAiJob(started.jobId, noHeartbeat)
      await readUntil(/"status":"completed"/)
      expect(text).toMatch(/"stage":"extracting_elements"|"status":"completed"/)
      expect(text).toContain('"status":"completed"')

      controller.abort()
      let closed = false
      for (let i = 0; i < 10 && !closed; i++) closed = (await reader.read()).done
      expect(closed).toBe(true)
      await db.delete(s.aiJob).where(d.eq(s.aiJob.id, other.id))
    })
  })
})
