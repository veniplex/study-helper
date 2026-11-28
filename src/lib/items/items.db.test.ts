/**
 * DB integration test of the item package: F06/F07 generation for a seeded topic
 * through the real gateway (scripted provider), the validation pipeline and its
 * promotion, idempotent re-runs, regeneration, learner control (edit, flag,
 * delete), legacy items, the read API, F10/F11/F12, the job runner, scoping and
 * the route handler. Skipped unless RUN_DB_TESTS=1 with a migrated Postgres
 * (pgvector):
 *
 *   RUN_DB_TESTS=1 DATABASE_URL=postgres://study:pw@localhost:55461/study \
 *     npx vitest run src/lib/items/items.db.test.ts
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import type { ItemValidationRecord } from "./types"

const RUN = process.env.RUN_DB_TESTS === "1"

const h = vi.hoisted(() => ({
  ai: { defaultEmbeddingModel: null as string | null, monthlyTokenLimitPerUser: 0 },
  tierOk: true,
  /** Budget error from the (n+1)th gateway call on; null = never. */
  budgetAt: null as number | null,
  gatewayCalls: 0,
  session: null as null | { user: { id: string } },
}))

vi.mock("server-only", () => ({}))
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }))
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
      aiUsage: { inputTokens: u.inputTokens ?? 0, outputTokens: u.outputTokens ?? 0, totalTokens: (u.inputTokens ?? 0) + (u.outputTokens ?? 0) },
    })
  }),
  usageFromError: () => null,
  recordAiAudit: vi.fn(async () => {}),
  recordAiUsage: vi.fn(async () => {}),
}))
vi.mock("@/lib/ai/usage", () => ({
  isOverLimit: vi.fn(async () => false),
  logUsage: vi.fn(async () => undefined),
  monthlyUsage: vi.fn(async () => ({ used: 0, limit: 0 })),
  dailyUsage: vi.fn(async () => ({ used: 0, limit: 0 })),
  jobUsage: vi.fn(async () => ({ used: 0, limit: 0 })),
}))
vi.mock("@/lib/audit", () => ({ logAudit: vi.fn(async () => undefined) }))
vi.mock("@/lib/llm/tiers", () => ({
  resolveTierModel: vi.fn(async () => (h.tierOk ? { ref: "p:big", source: "tier" } : null)),
  inSmallModelMode: vi.fn(async () => false),
}))
vi.mock("@/lib/llm/budget", () => ({
  checkBudgets: vi.fn(async () => {
    h.gatewayCalls++
    return h.budgetAt !== null && h.gatewayCalls > h.budgetAt
      ? { kind: "budget_exceeded", scope: "daily", message: "The daily AI token budget is used up." }
      : null
  }),
  noteJobUsage: vi.fn(),
}))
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
const enqueueAiJob = vi.fn(async () => "boss-job")
vi.mock("@/lib/jobs", () => ({
  enqueueAiJob,
  enqueueReingestJob: vi.fn(async () => "boss-reingest"),
  enqueueSummarizeMaterial: vi.fn(async () => {}),
  enqueueEmbedMaterial: vi.fn(async () => {}),
  QUEUE_AI_JOB: "ai-job",
  getBoss: vi.fn(async () => ({ cancel: vi.fn(async () => {}) })),
}))
vi.mock("@/lib/auth/session", () => ({
  getSession: vi.fn(async () => h.session),
  requireSession: vi.fn(async () => {
    if (!h.session) throw new Error("redirect")
    return h.session
  }),
}))
vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: vi.fn(() => true),
  tooManyRequests: () => new Response("too many", { status: 429 }),
}))

describe.skipIf(!RUN)("item package (DB)", () => {
  let db: typeof import("@/db").db
  let s: typeof import("@/db/schema")
  let d: typeof import("drizzle-orm")
  let provider: typeof import("@/lib/llm/provider")
  let fakeLib: typeof import("./golden/fake-model")
  let golden: typeof import("@/lib/knowledge/golden")
  let gen: typeof import("./generate")
  let manage: typeof import("./manage")
  let derive: typeof import("./derive")
  let queries: typeof import("./queries")
  let validate: typeof import("./validate")
  let store: typeof import("./store")
  let orchestrate: typeof import("./orchestrate")
  let handlers: typeof import("./job-handlers")
  let jobs: typeof import("@/lib/jobs/ai-job")
  let practice: typeof import("@/lib/practice/today-server")
  let cache: typeof import("@/lib/llm/cache")
  let actions: typeof import("../../app/[locale]/(app)/item-actions")
  let route: typeof import("../../app/api/topics/[id]/generate/route")
  let fake: ReturnType<typeof import("./golden/fake-model").createItemsFakeModel>

  const U1 = "g1-user"
  const U2 = "g1-other"
  const MOD = "g1-mod"
  const MOD2 = "g1-mod2"
  const TOPIC = "g1-topic"
  const noHeartbeat = { heartbeatMs: 0, enqueue: async () => "boss" as string | null }
  const course = () => golden.economicsCourse
  const goldenTopic = () => course().topics[1]!
  const el = (n: number) => `g1-e${n}`
  const ctx = () => ({ userId: U1 })

  function useFake(opts: import("./golden/fake-model").ItemsFakeOptions = {}) {
    fake = fakeLib.createItemsFakeModel(opts)
    vi.mocked(provider.callStructured).mockImplementation(async (call) => fake.respond(call))
    vi.mocked(provider.callText).mockImplementation(async (call) => fake.respond(call))
  }

  const run = (kinds: ("cards" | "questions")[] = ["cards", "questions"], extra: { regenerate?: boolean; deps?: import("./generate").GenerateDeps; userId?: string; topicId?: string } = {}) =>
    gen.generateItemsForTopic(
      { userId: extra.userId ?? U1, topicId: extra.topicId ?? TOPIC, kinds, regenerate: extra.regenerate },
      { userId: extra.userId ?? U1 },
      { embed: null, ...extra.deps }
    )

  /** Item rows with the validation record typed as the item package writes it. */
  type Row = Omit<typeof s.item.$inferSelect, "validation"> & { validation: ItemValidationRecord | null }
  const allItems = async () =>
    (await db.select().from(s.item).where(d.eq(s.item.moduleId, MOD)).orderBy(d.asc(s.item.createdAt), d.asc(s.item.id))) as unknown as Row[]
  const one = async (id: string) => (await db.query.item.findFirst({ where: d.eq(s.item.id, id) })) as unknown as Row | undefined
  const itemsWhere = async (f: (i: Row) => boolean) => (await allItems()).filter(f)
  const ready = (kind: "card" | "question") => itemsWhere((i) => i.kind === kind && i.status === "ready")
  const refsOf = (id: string) => db.select().from(s.sourceRef).where(d.and(d.eq(s.sourceRef.ownerType, "item"), d.eq(s.sourceRef.ownerId, id)))
  const linksOf = async (id: string) => (await db.select().from(s.itemElement).where(d.eq(s.itemElement.itemId, id))).map((l) => l.knowledgeElementId)

  async function seedCourse() {
    let n = 0
    for (const [m, material] of course().materials.entries()) {
      const id = `g1-m${m + 1}`
      await db.insert(s.material).values({ id, userId: U1, moduleId: MOD, kind: "file", name: material.name, storagePath: `x/${id}`, contentHash: `h-${id}`, extractionStatus: "ready" })
      await db.insert(s.materialChunk).values(
        material.chunks.map((c, i) => ({ id: `g1-c${++n}`, materialId: id, chunkIndex: i, content: c.text, level: 0, locator: c.locator, headingPath: c.headingPath, embedding: [c.text.length, 1, 0], embeddingModel: "fake:embed" }))
      )
    }
    await db.insert(s.outlineTopic).values({ id: TOPIC, moduleId: MOD, userId: U1, version: 1, title: goldenTopic().title, titleKey: "t", summary: goldenTopic().summary, status: "ok" })
    for (const [i, e] of goldenTopic().elements.entries()) {
      await db.insert(s.knowledgeElement).values({ id: el(i + 1), userId: U1, moduleId: MOD, topicId: TOPIC, type: e.type, title: e.title, statement: e.statement, difficulty: e.difficulty, status: "ready", origin: "generated", details: { verification: "verified" }, promptVersion: "F03@1" })
      for (const pos of e.sources) {
        const chunkNo = goldenTopic().chunks[pos - 1]!
        const chunk = await db.query.materialChunk.findFirst({ where: d.eq(s.materialChunk.id, `g1-c${chunkNo}`) })
        await db.insert(s.sourceRef).values({ userId: U1, moduleId: MOD, ownerType: "knowledge_element", ownerId: el(i + 1), chunkId: chunk!.id, materialId: chunk!.materialId, locator: chunk!.locator, materialName: "m" })
      }
    }
  }

  async function reset() {
    await db.delete(s.aiJob).where(d.eq(s.aiJob.moduleId, MOD))
    await db.delete(s.sourceRef).where(d.and(d.eq(s.sourceRef.ownerType, "item"), d.eq(s.sourceRef.userId, U1)))
    await db.delete(s.item).where(d.eq(s.item.userId, U1))
    await db.delete(s.attempt).where(d.eq(s.attempt.userId, U1))
    await db.delete(s.feedbackFlag).where(d.eq(s.feedbackFlag.userId, U1))
    await db.delete(s.memoryState).where(d.eq(s.memoryState.userId, U1))
    await db.update(s.knowledgeElement).set({ details: { verification: "verified" } }).where(d.eq(s.knowledgeElement.userId, U1))
  }

  beforeAll(async () => {
    ;({ db } = await import("@/db"))
    s = await import("@/db/schema")
    d = await import("drizzle-orm")
    provider = await import("@/lib/llm/provider")
    fakeLib = await import("./golden/fake-model")
    golden = await import("@/lib/knowledge/golden")
    gen = await import("./generate")
    manage = await import("./manage")
    derive = await import("./derive")
    queries = await import("./queries")
    validate = await import("./validate")
    store = await import("./store")
    orchestrate = await import("./orchestrate")
    handlers = await import("./job-handlers")
    jobs = await import("@/lib/jobs/ai-job")
    practice = await import("@/lib/practice/today-server")
    cache = await import("@/lib/llm/cache")
    actions = await import("../../app/[locale]/(app)/item-actions")
    route = await import("../../app/api/topics/[id]/generate/route")

    for (const u of [U1, U2]) await db.delete(s.user).where(d.eq(s.user.id, u))
    for (const [u, name] of [[U1, "g1a"], [U2, "g1b"]] as const) {
      await db.insert(s.user).values({ id: u, name, email: `${name}@x.de`, emailVerified: true })
      await db.insert(s.degreeProgram).values({ id: `${u}-prog`, userId: u, name: "P", gradingSystem: "german", sortOrder: 0, thesisMaxAttempts: 1 })
      await db.insert(s.semester).values({ id: `${u}-sem`, programId: `${u}-prog`, name: "S", sortOrder: 0 })
    }
    await db.insert(s.studyModule).values([
      { id: MOD, semesterId: `${U1}-sem`, name: "Economics", status: "active", sortOrder: 0, language: "en" },
      { id: MOD2, semesterId: `${U2}-sem`, name: "Foreign", status: "active", sortOrder: 0 },
    ])
    await seedCourse()
  })

  afterAll(async () => {
    if (!RUN) return
    for (const u of [U1, U2]) await db.delete(s.user).where(d.eq(s.user.id, u))
  })

  beforeEach(async () => {
    vi.clearAllMocks()
    cache.setLlmCacheStore(cache.createLruCache())
    h.tierOk = true
    h.budgetAt = null
    h.gatewayCalls = 0
    h.session = { user: { id: U1 } }
    handlers.itemDeps.generate = { embed: null }
    useFake()
    await reset()
  })

  // ---- Generation -----------------------------------------------------------------------------

  describe("generation for a seeded topic", () => {
    it("writes drafts and promotes them: item_element, source_ref and a validation record on every ready item", async () => {
      const res = await run()
      expect(res.ok).toBe(true)
      if (!res.ok || res.value.state !== "done") throw new Error("expected done")
      const cards = await ready("card")
      const questions = await ready("question")
      expect(cards).toHaveLength(5)
      expect(questions).toHaveLength(8)
      expect(res.value.ready).toMatchObject({ cards: 5, questions: 8, byLevel: { recall: 3, understand: 3, apply: 2 } })
      expect(questions.reduce<Record<string, number>>((m, q) => ({ ...m, [q.level]: (m[q.level] ?? 0) + 1 }), {})).toEqual({ recall: 3, understand: 3, apply: 2 })

      for (const i of [...cards, ...questions]) {
        expect(i.origin).toBe("generated")
        expect(i.moduleId).toBe(MOD)
        expect(i.deckId).toBeNull()
        expect(i.promptVersion).toBe(i.kind === "card" ? "F06@1" : "F07@1")
        // Linked to exactly the element it tests, with at least one source among that element's chunks.
        const links = await linksOf(i.id)
        expect(links).toHaveLength(1)
        const elementRefs = await db.select().from(s.sourceRef).where(d.and(d.eq(s.sourceRef.ownerType, "knowledge_element"), d.eq(s.sourceRef.ownerId, links[0]!)))
        const refs = await refsOf(i.id)
        expect(refs.length).toBeGreaterThan(0)
        for (const r of refs) {
          expect(elementRefs.map((e) => e.chunkId)).toContain(r.chunkId)
          expect(r.locator?.label).toBeTruthy()
          expect(r.quote).toBeTruthy()
        }
        // The validation record of a passed item.
        expect(i.validation).toMatchObject({ passed: true, repairs: 0, generatedBy: i.promptVersion })
        const checks = i.validation!.checks.map((c) => c.check)
        expect(checks).toContain("schema")
        expect(checks).toContain("grounding")
        expect(i.validation!.checks.every((c) => c.ok)).toBe(true)
      }
      for (const c of cards) expect(c.validation!.checks.map((x) => x.check)).toEqual(["schema", "language_length", "grounding"])
      // A closed question went through the blind solve; an open one has no key to solve.
      const closed = questions.filter((q) => ["cloze", "choice", "true_false"].includes((q.payload as { block: { type: string } }).block.type))
      expect(closed.length).toBeGreaterThan(0)
      for (const q of closed) expect(q.validation!.checks.map((c) => c.check)).toContain("solvability")
      for (const q of questions.filter((x) => !closed.includes(x))) expect(q.validation!.checks.map((c) => c.check)).not.toContain("solvability")
      expect(questions.every((q) => (q.payload as unknown as { meta: { form: string } }).meta.form.length > 0)).toBe(true)
      // Card payload shape.
      expect(cards[0]!.payload).toMatchObject({ front: expect.any(String), back: expect.any(String), cardType: expect.any(String) })
    })

    it("question payloads are valid LUF blocks and score with scoreBlock", async () => {
      await run(["questions"])
      const { blockSchema, scoreBlock, isClosedBlock } = await import("@/lib/luf")
      const { answerFromKey } = await import("./golden/answers")
      for (const q of await ready("question")) {
        const block = (q.payload as { block: unknown }).block
        const parsed = blockSchema.safeParse(block)
        expect(parsed.success).toBe(true)
        if (parsed.success && isClosedBlock(parsed.data)) {
          expect(scoreBlock(parsed.data, answerFromKey(parsed.data)).correct).toBe(true)
        }
      }
    })

    it("a second run adds nothing and asks the model for nothing; a missing item is topped up alone", async () => {
      await run()
      const before = await allItems()
      const calls = fake.count("cards") + fake.count("questions")
      const again = await run()
      expect(again.ok).toBe(true)
      if (again.ok && again.value.state === "done") {
        expect(again.value.cards).toMatchObject({ requested: 0, candidates: 0 })
        expect(again.value.questions).toMatchObject({ requested: 0, candidates: 0 })
      }
      expect(fake.count("cards") + fake.count("questions")).toBe(calls)
      expect((await allItems()).map((i) => i.id)).toEqual(before.map((i) => i.id))

      // The learner deletes one card: only that one comes back.
      const victim = (await ready("card"))[0]!
      await manage.removeItem(U1, victim.id)
      const third = await run(["cards"])
      expect(third.ok && third.value.state === "done" && third.value.cards?.requested).toBe(1)
      expect(await ready("card")).toHaveLength(5)
      expect(fake.count("cards")).toBe(2)
    })

    it("a failing blind solve leaves a draft that no read API returns as playable, and a later run replaces it without duplicates", async () => {
      useFake({ blind: () => "disagree" })
      const res = await run()
      expect(res.ok).toBe(true)
      const drafts = await itemsWhere((i) => i.kind === "question" && i.status === "draft")
      expect(drafts.length).toBeGreaterThan(0)
      for (const dr of drafts) {
        expect(dr.validation).toMatchObject({ passed: false, failedStage: "blind_solve" })
        expect(dr.validation!.reason).toContain("mismatch")
        expect(dr.validation!.retryable).toBeUndefined()
        // Their sources and element links exist (the reason is inspectable), but they are not playable.
        expect(await linksOf(dr.id)).toHaveLength(1)
      }
      const playable = await queries.getTopicItems(U1, TOPIC)
      expect(playable.every((v) => v.status === "ready" && v.playable)).toBe(true)
      expect(playable.some((v) => drafts.some((dr) => dr.id === v.id))).toBe(false)
      const withDrafts = await queries.getTopicItems(U1, TOPIC, { include: ["draft"] })
      const shown = withDrafts.filter((v) => drafts.some((dr) => dr.id === v.id))
      expect(shown).toHaveLength(drafts.length)
      expect(shown.every((v) => !v.playable && v.validation?.failedStage === "blind_solve")).toBe(true)
      expect((await queries.getItem(U1, drafts[0]!.id))?.playable).toBe(false)
      // Not in the topic counts as playable either.
      const counts = await queries.getTopicItemCounts(U1, TOPIC)
      expect(counts.byStatus.draft).toBe(drafts.length)
      expect(counts.playable.byKind.question).toBe((await ready("question")).length)

      // Fixed solver: the failed drafts are discarded and regenerated; the topic ends at its target without duplicates.
      useFake()
      const again = await run()
      expect(again.ok).toBe(true)
      expect((await ready("question")).length).toBe(8)
      expect(await itemsWhere((i) => i.status === "draft")).toHaveLength(0)
    })

    it("a grounding failure keeps the item a draft with the reason; unsupported statements never become ready", async () => {
      useFake({ grounding: (i) => (i.statement.includes("supply") || i.statement.includes("Supply") ? "unsupported" : "supported") })
      await run(["cards"])
      const bad = await itemsWhere((i) => i.status === "draft")
      for (const b of bad) expect(b.validation).toMatchObject({ passed: false, failedStage: "grounding" })
      expect((await ready("card")).length + bad.length).toBe(5)
    })

    it("code-stage failures get ONE repair round; a second failure stays a draft with the reason", async () => {
      useFake({
        cards: (o, { call }) =>
          call === 0
            ? { cards: o.cards.map((c, i) => (i === 0 ? { ...c, front: "Is it so?", back: "Yes" } : i === 1 ? { ...c, front: "Is it also so?", back: "No" } : c)) }
            : { cards: o.cards.map((c, i) => (i === 0 ? c : { ...c, front: "Is it still so?", back: "Yes" })) },
      })
      const res = await run(["cards"])
      expect(res.ok).toBe(true)
      if (!res.ok || res.value.state !== "done" || !res.value.cards) throw new Error("expected cards report")
      expect(fake.count("cards")).toBe(2)
      const cards = await allItems()
      const repaired = cards.filter((c) => c.status === "ready" && (c.validation?.repairs ?? 0) === 1)
      const failed = cards.filter((c) => c.status === "draft")
      expect(repaired).toHaveLength(1)
      expect(failed).toHaveLength(1)
      expect(failed[0]!.validation).toMatchObject({ passed: false, failedStage: "card_rules", repairs: 1 })
      expect(res.value.cards.codeFirstTry).toBe(3)
      expect(res.value.cards.codeAfterRepair).toBe(1)
      expect(res.value.cards.codeFailed).toHaveLength(1)
    })

    it("small-model mode: grounding is skipped, the item is marked unverified, the blind solve still runs", async () => {
      const res = await run(["questions"], { deps: { smallModelMode: async () => true } })
      expect(res.ok).toBe(true)
      expect(fake.count("grounding")).toBe(0)
      expect(fake.count("blind")).toBeGreaterThan(0)
      const qs = await ready("question")
      expect(qs).toHaveLength(8)
      expect(qs.every((q) => q.validation!.passed && q.validation!.unverified === true)).toBe(true)
    })

    it("items of an unverified element inherit the marker", async () => {
      await db.update(s.knowledgeElement).set({ details: { verification: "unverified" } }).where(d.eq(s.knowledgeElement.id, el(1)))
      await run(["cards"])
      const link = await db.select().from(s.itemElement).where(d.eq(s.itemElement.knowledgeElementId, el(1)))
      const card = await one(link[0]!.itemId!)
      expect(card!.status).toBe("ready")
      expect(card!.validation!.unverified).toBe(true)
      const other = (await ready("card")).filter((c) => c.id !== card!.id)
      expect(other.every((c) => c.validation!.unverified === undefined)).toBe(true)
    })

    it("near-duplicates are dropped: same normalised text and embedding similarity, against ready items of the topic", async () => {
      const mk = async (id: string, front: string, status: "ready" | "draft", vector: number[] | null) => {
        await db.insert(s.item).values({ id, userId: U1, moduleId: MOD, kind: "card", payload: { front, back: "A.", cardType: "fact" } as never, status, origin: "generated", level: "recall", validation: status === "ready" ? { passed: true, checks: [], repairs: 0, validatedAt: new Date().toISOString() } : validate.pendingRecord({ checks: [{ check: "schema", ok: true }], repairs: 0, generatedBy: "F06@1" }), embedding: vector, embeddingModel: vector ? "fake:e" : null })
        await db.insert(s.itemElement).values({ itemId: id, knowledgeElementId: el(1) })
        await db.insert(s.sourceRef).values({ userId: U1, moduleId: MOD, ownerType: "item", ownerId: id, chunkId: "g1-c4", materialId: "g1-m2", locator: null, materialName: "m", quote: "q" })
      }
      await mk("g1-orig", "What is elasticity?", "ready", [1, 0, 0])
      await mk("g1-dup-text", "what is  ELASTICITY?", "draft", null)
      await mk("g1-dup-emb", "Define the elasticity of demand.", "draft", null)
      await mk("g1-fresh", "How does revenue react to prices?", "draft", null)
      const vectors: Record<string, number[]> = {}
      const embed = async (texts: string[]) => ({
        vectors: texts.map((t) => (t.startsWith("Define") ? [0.99, 0.05, 0] : t.startsWith("How does revenue") ? [0, 1, 0] : [0, 0, 1])),
        model: "fake:e",
      })
      void vectors
      const res = await validate.validateDrafts({
        userId: U1,
        moduleId: MOD,
        itemIds: ["g1-dup-text", "g1-dup-emb", "g1-fresh"],
        ctx: ctx(),
        deps: { checker: (await import("@/lib/llm/functions/check-grounding")).gatewayGroundingChecker, solver: (await import("@/lib/checks/blind-solve")).gatewayBlindSolver(), embed },
      })
      expect(res.ok).toBe(true)
      expect(res.report.duplicatesDropped.map((x) => [x.id, x.how, x.of])).toEqual(
        expect.arrayContaining([["g1-dup-text", "text", "g1-orig"], ["g1-dup-emb", "embedding", "g1-orig"]])
      )
      expect(res.report.promoted).toEqual(["g1-fresh"])
      expect(await one("g1-dup-text")).toBeUndefined()
      expect(await one("g1-dup-emb")).toBeUndefined()
      expect(await refsOf("g1-dup-text")).toHaveLength(0)
      const fresh = await one("g1-fresh")
      expect(fresh).toMatchObject({ status: "ready", embeddingModel: "fake:e" })
    })

    it("budget pause: a stop during validation keeps retryable drafts, and the next run validates them instead of asking again", async () => {
      // Eight slots go out in batches of six. F07 call (1), grounding (2), blind solve (3): stop right before the blind solve of batch one.
      h.budgetAt = 2
      const res = await run(["questions"])
      expect(res.ok).toBe(false)
      if (!res.ok) expect(res.error.kind).toBe("budget_exceeded")
      const drafts = await itemsWhere((i) => i.status === "draft")
      expect(drafts).toHaveLength(6)
      expect(drafts.every((x) => x.validation?.retryable === true)).toBe(true)
      expect(await ready("question")).toHaveLength(0)
      expect(fake.count("questions")).toBe(1)

      h.budgetAt = null
      const again = await run(["questions"])
      expect(again.ok).toBe(true)
      // The six waiting drafts are validated, not asked for again: only the two slots of batch two cost a new call.
      expect(fake.count("questions")).toBe(2)
      expect(await ready("question")).toHaveLength(8)
      expect(await itemsWhere((i) => i.status === "draft")).toHaveLength(0)
      if (again.ok && again.value.state === "done") {
        expect(again.value.cleanup.revalidated).toBe(6)
        expect(again.value.questions?.requested).toBe(2)
      }
    })

    it("an unavailable model is a typed failure that writes nothing", async () => {
      h.tierOk = false
      const res = await run()
      expect(res.ok).toBe(false)
      if (!res.ok) expect(res.error).toMatchObject({ kind: "unavailable", reason: "no_model" })
      expect(await allItems()).toHaveLength(0)
    })
  })

  // ---- Learner control ----------------------------------------------------------------------------

  describe("learner control", () => {
    it("a flagged item leaves the Today queue at once, goes to re-validation, and can be restored", async () => {
      await run(["cards"])
      const card = (await ready("card"))[0]!
      const [ke] = await linksOf(card.id)
      await db.insert(s.memoryState).values({ userId: U1, knowledgeElementId: ke!, state: 2, due: new Date(Date.now() - 2 * 86_400_000), stability: 5, reps: 3 })
      const before = JSON.stringify(await practice.getTodayQueue(U1))
      expect(before).toContain(`"itemId":"${card.id}"`)

      const flag = await manage.flagItem(U1, card.id, "wrong", "the answer is outdated")
      expect(flag.ok).toBe(true)
      expect((await one(card.id))!.status).toBe("flagged")
      expect(JSON.stringify(await practice.getTodayQueue(U1))).not.toContain(card.id)
      const flags = await db.select().from(s.feedbackFlag).where(d.eq(s.feedbackFlag.ownerId, card.id))
      expect(flags).toMatchObject([{ reason: "wrong", note: "the answer is outdated", ownerType: "item", promptVersion: "F06@1", resolvedAt: null }])
      // Flagging twice with the same reason does not pile up flags.
      await manage.flagItem(U1, card.id, "wrong")
      expect(await db.select().from(s.feedbackFlag).where(d.eq(s.feedbackFlag.ownerId, card.id))).toHaveLength(1)
      // Not playable any more, and invalid reasons are refused.
      expect((await queries.getTopicItems(U1, TOPIC)).some((v) => v.id === card.id)).toBe(false)
      expect(await manage.flagItem(U1, card.id, "nonsense" as never)).toMatchObject({ ok: false })

      // Re-validation passes: stays flagged with a fresh record; restoring puts it back in the queue.
      const re = await manage.revalidateFlaggedItem(U1, card.id, ctx(), { embed: null })
      expect(re).toMatchObject({ ok: true, passed: true, status: "flagged" })
      const after = await one(card.id)
      expect(after!.validation!.revalidation).toMatchObject({ passed: true })
      expect(await manage.restoreItem(U1, card.id)).toMatchObject({ ok: true })
      expect(JSON.stringify(await practice.getTodayQueue(U1))).toContain(`"itemId":"${card.id}"`)
      expect((await db.select().from(s.feedbackFlag).where(d.eq(s.feedbackFlag.ownerId, card.id)))[0]!.resolvedAt).not.toBeNull()
    })

    it("a flagged item that fails re-validation is retired", async () => {
      await run(["cards"])
      const card = (await ready("card"))[0]!
      await manage.flagItem(U1, card.id, "off_topic")
      useFake({ grounding: () => "contradicted" })
      const re = await manage.revalidateFlaggedItem(U1, card.id, ctx(), { embed: null })
      expect(re).toMatchObject({ ok: true, passed: false, status: "retired" })
      expect((await one(card.id))!.status).toBe("retired")
      // A generated item that did not pass validation cannot be restored.
      expect(await manage.restoreItem(U1, card.id)).toMatchObject({ ok: false })
    })

    it("an edit is re-checked, marks the item edited, and survives regeneration; attempted items are not retired either", async () => {
      await run()
      const cards = await ready("card")
      const questions = await ready("question")
      const edited = cards[0]!
      const bad = await manage.editItem(U1, edited.id, { front: "Is it elastic?", back: "Yes" })
      expect(bad).toMatchObject({ ok: false, error: { kind: "invalid" } })
      expect((await one(edited.id))!.payload).toEqual(edited.payload)
      const ok = await manage.editItem(U1, edited.id, { front: "What does the learner call this idea?", back: "My own words." })
      expect(ok.ok).toBe(true)
      const row = (await one(edited.id))!
      expect(row).toMatchObject({ origin: "manual", status: "ready", embedding: null })
      expect(row.payload).toMatchObject({ front: "What does the learner call this idea?", meta: { edited: true } })
      expect(row.validation).toMatchObject({ passed: true })
      expect(row.validation!.editedAt).toBeTruthy()

      // A question edit with a broken key is refused; a good one saves.
      const q = questions.find((x) => (x.payload as { block: { type: string } }).block.type === "cloze")!
      const block = { ...(q.payload as { block: Record<string, unknown> }).block, gaps: {} }
      expect(await manage.editItem(U1, q.id, { block })).toMatchObject({ ok: false })
      const attempted = questions.find((x) => x.id !== q.id)!
      await db.insert(s.attempt).values({ userId: U1, moduleId: MOD, ownerType: "item", ownerId: attempted.id, answer: [], score: 1, maxScore: 1, idempotencyKey: "g1-att-1", attemptedAt: new Date() })

      const res = await run(["cards", "questions"], { regenerate: true })
      expect(res.ok).toBe(true)
      const after = (await allItems()).reduce<Record<string, string>>((m, i) => ({ ...m, [i.id]: i.status }), {})
      expect(after[edited.id]).toBe("ready")
      expect(after[attempted.id]).toBe("ready")
      // Everything else generated, unedited and unattempted was retired and replaced.
      for (const c of cards.slice(1)) expect(after[c.id]).toBe("retired")
      for (const x of questions.filter((y) => y.id !== attempted.id)) expect(after[x.id]).toBe("retired")
      expect(await ready("card")).toHaveLength(5)
      expect((await one(edited.id))!.payload).toMatchObject({ front: "What does the learner call this idea?" })
      if (res.ok && res.value.state === "done") expect(res.value.cleanup.retired).toBe(cards.length - 1 + questions.length - 1)
      // regenerate asked the model again.
      expect(fake.count("cards")).toBe(2)
    })

    it("legacy, Anki and hand-written items are never touched, and they count toward the targets", async () => {
      const mk = (id: string, origin: "legacy" | "anki" | "manual", front: string) =>
        db.insert(s.item).values({ id, userId: U1, moduleId: MOD, kind: "card", payload: { front, back: "Mine." }, status: "ready", origin, level: "recall", legacyRef: origin === "legacy" ? `flashcard:${id}` : null })
      await mk("g1-leg", "legacy", "Legacy card?")
      await mk("g1-anki", "anki", "Anki card?")
      await mk("g1-man", "manual", "Manual card?")
      for (const id of ["g1-leg", "g1-anki", "g1-man"]) await db.insert(s.itemElement).values({ itemId: id, knowledgeElementId: el(1) })
      const before = await db.select().from(s.item).where(d.inArray(s.item.id, ["g1-leg", "g1-anki", "g1-man"]))

      const res = await run(["cards"], { regenerate: true })
      expect(res.ok).toBe(true)
      expect(await db.select().from(s.item).where(d.inArray(s.item.id, ["g1-leg", "g1-anki", "g1-man"]))).toEqual(before)
      // Element 1 already has cards of the learner: no generated card for it, the other four get one.
      const generated = (await ready("card")).filter((c) => c.origin === "generated")
      expect(generated).toHaveLength(4)
      expect(await Promise.all(generated.map(async (c) => (await linksOf(c.id))[0]))).not.toContain(el(1))
    })

    it("deleting removes the item's source refs; an item with attempts is retired instead", async () => {
      await run(["cards"])
      const [a, b] = await ready("card")
      expect((await refsOf(a!.id)).length).toBeGreaterThan(0)
      expect(await manage.removeItem(U1, a!.id)).toMatchObject({ ok: true, removed: "deleted" })
      expect(await one(a!.id)).toBeUndefined()
      expect(await refsOf(a!.id)).toHaveLength(0)
      expect(await db.select().from(s.itemElement).where(d.eq(s.itemElement.itemId, a!.id))).toHaveLength(0)

      await db.insert(s.attempt).values({ userId: U1, moduleId: MOD, ownerType: "item", ownerId: b!.id, answer: {}, score: 1, maxScore: 1, idempotencyKey: "g1-att-2", attemptedAt: new Date() })
      expect(await manage.removeItem(U1, b!.id)).toMatchObject({ ok: true, removed: "retired" })
      expect((await one(b!.id))!.status).toBe("retired")
      expect((await refsOf(b!.id)).length).toBeGreaterThan(0)
      expect(await manage.removeItem(U1, b!.id, { hard: true })).toMatchObject({ ok: true, removed: "deleted" })
      expect(await refsOf(b!.id)).toHaveLength(0)
    })
  })

  // ---- Read API ------------------------------------------------------------------------------------

  describe("read API", () => {
    it("items of a topic, element and group with status, sources and validation summary; counts per topic", async () => {
      await run()
      const items = await queries.getTopicItems(U1, TOPIC)
      expect(items).toHaveLength(13)
      const card = items.find((i) => i.kind === "card")!
      expect(card).toMatchObject({ status: "ready", origin: "generated", playable: true, edited: false, variantOf: null, promptVersion: "F06@1" })
      expect(card.sources[0]).toMatchObject({ materialName: expect.any(String), locator: expect.stringMatching(/^(page|p\.|pp\.|slide)/i), chunkId: expect.any(String) })
      expect(card.validation).toMatchObject({ passed: true, unverified: false, failedStage: null, repairs: 0 })
      expect(card.validation!.passedChecks).toEqual(expect.arrayContaining(["schema", "grounding"]))
      expect((await queries.getTopicItems(U1, TOPIC, { kind: "question", level: "apply" })).every((i) => i.kind === "question" && i.level === "apply")).toBe(true)
      expect((await queries.getElementItems(U1, el(1))).every((i) => i.elementIds.includes(el(1)))).toBe(true)

      const counts = await queries.getItemCountsByTopic(U1, MOD)
      expect(counts[TOPIC]).toMatchObject({
        total: 13,
        playable: { total: 13, byKind: { card: 5, question: 8 }, byLevel: { recall: 8, understand: 3, apply: 2 } },
        byStatus: { ready: 13, draft: 0, flagged: 0, retired: 0 },
      })
      expect(counts[TOPIC]!.cells.reduce((n, c) => n + c.count, 0)).toBe(13)
    })

    it("another user reads nothing", async () => {
      await run()
      const any = (await ready("card"))[0]!
      expect(await queries.getTopicItems(U2, TOPIC, { include: ["draft", "ready", "flagged", "retired"] })).toEqual([])
      expect(await queries.getElementItems(U2, el(1))).toEqual([])
      expect(await queries.getItem(U2, any.id)).toBeNull()
      expect(await queries.getItemCountsByTopic(U2, MOD)).toEqual({})
      expect((await queries.getTopicItemCounts(U2, TOPIC)).total).toBe(0)
    })
  })

  // ---- F10, F11, F12 -------------------------------------------------------------------------------

  describe("F10, F11, F12 on stored items", () => {
    it("F10 stores two prompts on the item, serves them from the cache and asks again on request", async () => {
      await run(["cards"])
      const card = (await ready("card"))[0]!
      const first = await derive.elaborateItem(U1, card.id, ctx())
      expect(first).toMatchObject({ ok: true, cached: false })
      expect(fake.count("elaboration")).toBe(1)
      const stored = (await one(card.id))!.payload as unknown as { meta: { elaborations: { prompts: unknown[]; promptVersion: string } } }
      expect(stored.meta.elaborations.prompts).toHaveLength(2)
      expect(stored.meta.elaborations.promptVersion).toBe("F10@1")
      expect(await derive.elaborateItem(U1, card.id, ctx())).toMatchObject({ ok: true, cached: true })
      expect(fake.count("elaboration")).toBe(1)
      expect(await derive.elaborateItem(U1, card.id, ctx(), { regenerate: true })).toMatchObject({ ok: true, cached: false })
      expect(fake.count("elaboration")).toBe(2)
      expect(await derive.elaborateItem(U2, card.id, { userId: U2 })).toMatchObject({ ok: false, error: { kind: "not_found" } })
    })

    it("F11 stores an ungrounded aid on the item, never as an item and without sources", async () => {
      await run(["cards"])
      const card = (await ready("card"))[0]!
      const count = (await allItems()).length
      const refsBefore = (await refsOf(card.id)).length
      const res = await derive.memoryAidForItem(U1, card.id, ctx(), { kind: "analogy" })
      expect(res).toMatchObject({ ok: true, aid: { ungrounded: true, kind: "analogy" } })
      await derive.memoryAidForItem(U1, card.id, ctx())
      const payload = (await one(card.id))!.payload as unknown as { front: string; meta: { aids: { ungrounded: boolean; promptVersion: string }[] } }
      expect(payload.meta.aids).toHaveLength(2)
      expect(payload.meta.aids.every((a) => a.ungrounded === true && a.promptVersion === "F11@1")).toBe(true)
      expect(payload.front).toBe((card.payload as { front: string }).front)
      expect((await allItems()).length).toBe(count)
      expect((await refsOf(card.id)).length).toBe(refsBefore)
    })

    it("F12 creates a validated variant linked to the original, with its sources and elements; the original is untouched", async () => {
      await run(["cards", "questions"])
      const card = (await ready("card"))[0]!
      const out = await derive.adaptItemFor(U1, card.id, { instruction: "simpler" }, ctx(), { embed: null })
      expect(out).toMatchObject({ ok: true, status: "ready" })
      if (!out.ok) return
      const variant = (await one(out.itemId))!
      expect(variant).toMatchObject({ kind: "card", status: "ready", origin: "generated", parentItemId: card.id, promptVersion: "F12@1" })
      expect(variant.payload).toMatchObject({ meta: { variantOf: card.id, adaptation: "simpler" } })
      expect(variant.validation).toMatchObject({ passed: true })
      expect(await linksOf(variant.id)).toEqual(await linksOf(card.id))
      expect((await refsOf(variant.id)).length).toBeGreaterThan(0)
      expect(await one(card.id)).toMatchObject({ payload: card.payload, status: "ready" })
      expect((await queries.getItem(U1, variant.id))?.variantOf).toBe(card.id)

      // A question variant goes through the same stages (blind solve included).
      const q = (await ready("question")).find((x) => (x.payload as { block: { type: string } }).block.type === "cloze")!
      const blindBefore = fake.count("blind")
      const vq = await derive.adaptItemFor(U1, q.id, { instruction: "new_variant" }, ctx(), { embed: null })
      expect(vq.ok).toBe(true)
      expect(fake.count("blind")).toBeGreaterThan(blindBefore)

      // Language needs a target; a foreign user is refused.
      expect(await derive.adaptItemFor(U1, card.id, { instruction: "other_language" }, ctx(), { embed: null })).toMatchObject({ ok: false, error: { kind: "invalid" } })
      expect(await derive.adaptItemFor(U2, card.id, { instruction: "simpler" }, { userId: U2 }, { embed: null })).toMatchObject({ ok: false, error: { kind: "not_found" } })
    })

    it("F12 keeps a failing variant as a draft with the reason, and refuses an item without sources", async () => {
      await run(["cards"])
      const card = (await ready("card"))[0]!
      useFake({ grounding: () => "unsupported" })
      const out = await derive.adaptItemFor(U1, card.id, { instruction: "harder" }, ctx(), { embed: null })
      expect(out).toMatchObject({ ok: true, status: "draft" })
      if (out.ok) expect(out.reason).toContain("grounding")

      await db.insert(s.item).values({ id: "g1-nosrc", userId: U1, moduleId: MOD, kind: "card", payload: { front: "Mine?", back: "Yes." }, status: "ready", origin: "manual", level: "recall" })
      await db.insert(s.knowledgeElement).values({ id: "g1-ke-nosrc", userId: U1, moduleId: MOD, type: "fact", title: "Own", statement: "Own", status: "ready", origin: "manual" })
      await db.insert(s.itemElement).values({ itemId: "g1-nosrc", knowledgeElementId: "g1-ke-nosrc" })
      expect(await derive.adaptItemFor(U1, "g1-nosrc", { instruction: "simpler" }, ctx(), { embed: null })).toMatchObject({ ok: false, error: { reason: "no_sources" } })
    })
  })

  // ---- Entry points ---------------------------------------------------------------------------------

  describe("jobs, actions and the route", () => {
    it("generate-items runs as an AI job: completes with a report, pauses on the budget and resumes", async () => {
      const started = await orchestrate.startTopicItemsJob({ userId: U1, topicId: TOPIC, kinds: ["cards", "questions"] }, noHeartbeat)
      expect(started.ok).toBe(true)
      if (!started.ok) return
      // A double click joins the running job.
      const twice = await orchestrate.startTopicItemsJob({ userId: U1, topicId: TOPIC, kinds: ["questions", "cards"] }, noHeartbeat)
      expect(twice).toMatchObject({ ok: true, jobId: started.jobId, joined: true })

      h.budgetAt = 3
      await jobs.runAiJob(started.jobId, noHeartbeat)
      let job = (await db.query.aiJob.findFirst({ where: d.eq(s.aiJob.id, started.jobId) }))!
      expect(job.status).toBe("paused")
      expect(job.function).toBe("F07")

      h.budgetAt = null
      const resumed = await orchestrate.startTopicItemsJob({ userId: U1, topicId: TOPIC, kinds: ["cards", "questions"] }, noHeartbeat)
      expect(resumed).toMatchObject({ ok: true, jobId: started.jobId, resumed: true })
      await jobs.runAiJob(started.jobId, noHeartbeat)
      job = (await db.query.aiJob.findFirst({ where: d.eq(s.aiJob.id, started.jobId) }))!
      expect(job.status).toBe("completed")
      expect(job.progress).toMatchObject({ stage: "done" })
      expect((job.inputRef.params as { report: { ready: { cards: number; questions: number } } }).report.ready).toMatchObject({ cards: 5, questions: 8 })
      expect(await ready("card")).toHaveLength(5)
      expect(await ready("question")).toHaveLength(8)
      expect(job.usage!.calls).toBeGreaterThan(0)
    })

    it("the course job walks the topics with per-topic state", async () => {
      const res = await orchestrate.startCourseItemsJob({ userId: U1, moduleId: MOD, kinds: ["cards"] }, noHeartbeat)
      expect(res.ok).toBe(true)
      if (!res.ok) return
      await jobs.runAiJob(res.jobId, noHeartbeat)
      const job = (await db.query.aiJob.findFirst({ where: d.eq(s.aiJob.id, res.jobId) }))!
      expect(job.status).toBe("completed")
      expect((job.inputRef.params as { topics: { id: string; state: string; ready: number }[] }).topics).toEqual([expect.objectContaining({ id: TOPIC, state: "done", ready: 5 })])
    })

    it("scoping: another user's topic id is rejected everywhere", async () => {
      expect(await orchestrate.startTopicItemsJob({ userId: U2, topicId: TOPIC, kinds: ["cards"] }, noHeartbeat)).toMatchObject({ ok: false, error: { kind: "not_found" } })
      expect(await orchestrate.startTopicGeneration({ userId: U2, topicId: TOPIC, kinds: ["cards"] }, noHeartbeat)).toMatchObject({ ok: false, error: { kind: "not_found" } })
      const out = await run(["cards"], { userId: U2 })
      expect(out).toMatchObject({ ok: true, value: { state: "skipped", reason: "gone" } })
      expect(fake.count("cards")).toBe(0)
      await run(["cards"])
      const mine = (await ready("card"))[0]!
      h.session = { user: { id: U2 } }
      expect(await actions.flagItemAction(mine.id, "wrong")).toMatchObject({ ok: false, error: { kind: "not_found" } })
      expect(await actions.updateItem(mine.id, { front: "Stolen?" })).toMatchObject({ ok: false, error: { kind: "not_found" } })
      expect(await actions.removeItemAction(mine.id)).toMatchObject({ ok: false, error: { kind: "not_found" } })
      expect(await actions.generateForTopic({ topicId: TOPIC, kinds: ["cards"] })).toMatchObject({ ok: false, error: { kind: "not_found" } })
      expect(await actions.loadTopicItems(TOPIC)).toEqual([])
      expect((await one(mine.id))!.status).toBe("ready")
      await expect(actions.generateForCourse(MOD)).rejects.toThrow()
    })

    it("the actions return plain results for the signed-in user", async () => {
      const started = await actions.generateForTopic({ topicId: TOPIC, kinds: ["cards", "questions"] })
      expect(started).toMatchObject({ ok: true, joined: false, kinds: ["cards", "questions"] })
      await run()
      const card = (await ready("card"))[0]!
      expect(await actions.flagItemAction(card.id, "unclear")).toMatchObject({ ok: true })
      expect(await actions.restoreItemAction(card.id)).toMatchObject({ ok: true })
      expect(await actions.updateItem(card.id, { back: "Edited back." })).toMatchObject({ ok: true })
      expect(await actions.elaborateItemAction(card.id)).toMatchObject({ ok: true, cached: false })
      expect(await actions.memoryAidAction(card.id, { kind: "mnemonic" })).toMatchObject({ ok: true, aid: { ungrounded: true } })
      expect(await actions.adaptItemAction(card.id, { instruction: "new_variant" })).toMatchObject({ ok: true })
      expect((await actions.loadItemCounts(MOD))[TOPIC]!.total).toBeGreaterThan(13)
      expect(await actions.removeItemAction(card.id)).toMatchObject({ ok: true })
    })

    it("POST /api/topics/[id]/generate: 401, 400, 404, 202 with a job id, unit typed as not available", async () => {
      const call = (body: unknown, id = TOPIC) =>
        route.POST(new Request("http://x/api/topics/x/generate", { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" } }), { params: Promise.resolve({ id }) })
      h.session = null
      expect((await call({ kinds: ["cards"] })).status).toBe(401)
      h.session = { user: { id: U1 } }
      expect((await call({ kinds: [] })).status).toBe(400)
      expect((await call({ kinds: ["flashcards"] })).status).toBe(400)
      expect((await call({ kinds: ["cards"] }, "nope")).status).toBe(404)
      const ok = await call({ kinds: ["cards", "questions"], pattern: null })
      expect(ok.status).toBe(202)
      expect(await ok.json()).toMatchObject({ jobId: expect.any(String), kinds: ["cards", "questions"] })
      const mixed = await call({ kinds: ["cards", "unit"], pattern: "playground" })
      expect(mixed.status).toBe(202)
      expect(await mixed.json()).toMatchObject({ unit: { ok: false, error: { kind: "not_available" } } })
      const unitOnly = await call({ kinds: ["unit"] })
      expect(unitOnly.status).toBe(501)
      expect(await unitOnly.json()).toMatchObject({ error: { kind: "not_available" } })
      h.session = { user: { id: U2 } }
      expect((await call({ kinds: ["cards"] })).status).toBe(404)
      h.tierOk = false
      h.session = { user: { id: U1 } }
      expect((await call({ kinds: ["questions"] })).status).toBe(409)
    })

    it("a registered unit generator receives the request (the hook of the unit package)", async () => {
      const seen: unknown[] = []
      orchestrate.UNIT_GENERATORS.generate = async (input) => {
        seen.push(input)
        return { ok: true, jobId: "unit-job-1" }
      }
      try {
        const res = await orchestrate.startTopicGeneration({ userId: U1, topicId: TOPIC, kinds: ["unit"], pattern: "playground" }, noHeartbeat)
        expect(res).toMatchObject({ ok: true, jobId: "unit-job-1", kinds: [] })
        expect(seen).toEqual([{ userId: U1, moduleId: MOD, topicId: TOPIC, pattern: "playground" }])
      } finally {
        orchestrate.UNIT_GENERATORS.generate = null
      }
    })
  })

  it("store: loadChunksByIds never returns another user's or course's chunks", async () => {
    expect(await store.loadChunksByIds(U2, null, ["g1-c4"])).toEqual([])
    expect(await store.loadChunksByIds(U1, MOD2, ["g1-c4"])).toEqual([])
    expect((await store.loadChunksByIds(U1, MOD, ["g1-c4"])).map((c) => c.id)).toEqual(["g1-c4"])
  })
})
