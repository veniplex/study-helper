/**
 * DB + disk integration test for ingestion with locators, the chunk identity
 * constraint, the dedupe migration and the re-ingestion job. Skipped unless
 * RUN_DB_TESTS=1 with a migrated Postgres (pgvector) and a writable UPLOAD_DIR:
 *
 *   RUN_DB_TESTS=1 DATABASE_URL=postgres://study:pw@localhost:55432/study \
 *     UPLOAD_DIR=/tmp/shwp4-uploads npx vitest run src/lib/ingest/ingest.db.test.ts
 *
 * The embedding provider is replaced by a fake; everything else is real.
 */
import { readFileSync } from "node:fs"
import path from "node:path"
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import { strToU8, zipSync } from "fflate"

const RUN = process.env.RUN_DB_TESTS === "1"

const ai = vi.hoisted(() => ({
  setting: { defaultEmbeddingModel: "fake:embed", monthlyTokenLimitPerUser: 0 } as {
    defaultEmbeddingModel: string | null
    monthlyTokenLimitPerUser: number
  },
}))

vi.mock("server-only", () => ({}))
vi.mock("@/lib/settings", () => ({
  getSetting: vi.fn(async (key: string) => (key === "ai" ? ai.setting : null)),
  setSetting: vi.fn(),
}))
const enqueueSummarizeMaterial = vi.fn(async () => {})
const enqueueEmbedMaterial = vi.fn(async () => {})
const enqueueReingestJob = vi.fn(async () => "boss-job-1")
vi.mock("@/lib/jobs", () => ({
  enqueueSummarizeMaterial,
  enqueueEmbedMaterial,
  enqueueReingestJob,
}))
vi.mock("@/lib/ai/registry", () => ({
  getEmbeddingModel: vi.fn(async () => ({})),
  getLanguageModel: vi.fn(async () => ({})),
  resolveModelForUser: vi.fn(async () => null),
  getTranscriptionModel: vi.fn(async () => null),
}))
vi.mock("@/lib/ai/run", () => ({
  runAi: vi.fn(async (_ctx: unknown, fn: () => Promise<object>) =>
    Object.assign(await fn(), { aiUsage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 } })
  ),
  recordAiAudit: vi.fn(async () => {}),
  recordAiUsage: vi.fn(async () => {}),
}))

const fixture = (name: string) => readFileSync(path.join(__dirname, "fixtures", name))

describe.skipIf(!RUN)("ingestion with locators (DB + disk)", () => {
  let db: typeof import("@/db").db
  let schema: typeof import("@/db/schema")
  let storage: typeof import("@/lib/storage")
  let rag: typeof import("@/lib/ai/rag")
  let reingest: typeof import("./reingest")
  let terminal: typeof import("./terminal")
  let sidecar: typeof import("./sidecar")
  let chunksLib: typeof import("./chunks")
  let d: typeof import("drizzle-orm")
  let EMBED: typeof import("./embed")

  const uid = "wp4-user"
  const mod = "wp4-module"
  let seq = 0

  type EmbedFn = import("./embed").EmbedFn
  const fakeEmbed: EmbedFn = async (values) => ({
    embeddings: values.map((v) => [v.length, 1, 0]),
    inputTokens: values.reduce((n, v) => n + Math.ceil(v.length / 4), 0),
  })

  beforeAll(async () => {
    ;({ db } = await import("@/db"))
    schema = await import("@/db/schema")
    storage = await import("@/lib/storage")
    rag = await import("@/lib/ai/rag")
    reingest = await import("./reingest")
    terminal = await import("./terminal")
    sidecar = await import("./sidecar")
    chunksLib = await import("./chunks")
    EMBED = await import("./embed")
    d = await import("drizzle-orm")
    await db.delete(schema.user).where(d.eq(schema.user.id, uid))
    await db
      .insert(schema.user)
      .values({ id: uid, name: "W", email: "wp4@x.de", emailVerified: true })
    await db.insert(schema.degreeProgram).values({
      id: "wp4-prog",
      userId: uid,
      name: "P",
      gradingSystem: "german",
      sortOrder: 0,
      thesisMaxAttempts: 1,
    })
    await db
      .insert(schema.semester)
      .values({ id: "wp4-sem", programId: "wp4-prog", name: "S", sortOrder: 0 })
    await db
      .insert(schema.studyModule)
      .values({ id: mod, semesterId: "wp4-sem", name: "M", status: "active", sortOrder: 0 })
  })

  afterAll(async () => {
    if (RUN) await db.delete(schema.user).where(d.eq(schema.user.id, uid))
  })

  beforeEach(() => {
    vi.clearAllMocks()
    ai.setting.monthlyTokenLimitPerUser = 0
    ai.setting.defaultEmbeddingModel = "fake:embed"
  })

  /** Stores a fixture as a material of `moduleId`, returns its id. */
  async function addFile(
    name: string,
    mime: string,
    data: Buffer | Uint8Array,
    moduleId = mod
  ): Promise<string> {
    const storagePath = await storage.saveFile(uid, name, Buffer.from(data))
    const id = `wp4-mat-${++seq}`
    await db.insert(schema.material).values({
      id,
      userId: uid,
      moduleId,
      kind: "file",
      name,
      storagePath,
      mimeType: mime,
      sizeBytes: data.byteLength,
      contentHash: `hash-${id}`,
      extractionStatus: "pending",
    })
    return id
  }

  async function leafChunks(materialId: string) {
    return db
      .select()
      .from(schema.materialChunk)
      .where(
        d.and(d.eq(schema.materialChunk.materialId, materialId), d.eq(schema.materialChunk.level, 0))
      )
      .orderBy(d.asc(schema.materialChunk.chunkIndex))
  }

  /** Pretends this material was ingested by 1.x: old-style chunks, no locator, no heading path. */
  async function seedLegacyChunks(materialId: string, count = 3, withSummary = true) {
    await db.delete(schema.materialChunk).where(d.eq(schema.materialChunk.materialId, materialId))
    await db.insert(schema.materialChunk).values(
      Array.from({ length: count }, (_, i) => ({
        id: `${materialId}-old-${i}`,
        materialId,
        chunkIndex: i,
        content: `legacy chunk ${i} of ${materialId}`,
        embedding: [1, 1, 1],
        embeddingModel: "fake:embed",
        level: 0,
      }))
    )
    if (withSummary) {
      await db.insert(schema.materialChunk).values({
        id: `${materialId}-old-sum`,
        materialId,
        chunkIndex: 0,
        content: "legacy summary",
        embedding: [1, 1, 1],
        embeddingModel: "fake:embed",
        level: 1,
      })
    }
    await db
      .update(schema.material)
      .set({ extractionStatus: "ready", chunksTotal: count, chunksEmbedded: count })
      .where(d.eq(schema.material.id, materialId))
  }

  const labels = (rows: Array<{ locator: { label: string } | null }>) =>
    rows.map((r) => r.locator?.label ?? null)

  // ------------------------------------------------------------------ ingestion

  describe("processMaterial stores locators", () => {
    it("PDF: page locators, heading paths, plain text and the segments sidecar", async () => {
      const id = await addFile("headings.pdf", "application/pdf", fixture("headings.pdf"))
      await expect(rag.processMaterial(id, { embed: fakeEmbed })).resolves.toBe("ready")

      const rows = await leafChunks(id)
      expect(labels(rows)).toEqual(["p. 1", "pp. 2–3", "p. 3"])
      expect(rows.map((r) => r.headingPath)).toEqual([
        ["1 Introduction"],
        ["1 Introduction", "1.1 Background"],
        ["2 Method"],
      ])
      expect(rows[1]!.locator).toMatchObject({ kind: "page", start: 2, end: 3 })
      expect(rows.map((r) => r.chunkIndex)).toEqual([0, 1, 2])
      expect(rows.every((r) => r.embeddingModel === "fake:embed" && r.embedding?.length === 3)).toBe(true)

      const row = await db.query.material.findFirst({ where: d.eq(schema.material.id, id) })
      expect(row).toMatchObject({ extractionStatus: "ready", chunksTotal: 3, chunksEmbedded: 3 })
      expect(row!.textStoragePath).toMatch(/\.txt$/)
      const text = await storage.readStoredText(row!.textStoragePath!)
      expect(text).toContain("1 Introduction")
      expect(row!.charCount).toBe(text.length)
      const side = await sidecar.readSidecar(row!.textStoragePath!)
      expect(side?.extractor).toBe("pdf")
      expect(side?.segments.map((s) => s.locator?.label)).toEqual(["p. 1", "p. 2", "p. 3", "p. 3"])
    })

    it("PPTX: slide locators with notes in their own chunk", async () => {
      const id = await addFile(
        "slides.pptx",
        "application/vnd.openxmlformats-officedocument.presentationml.presentation",
        fixture("slides.pptx")
      )
      await rag.processMaterial(id, { embed: fakeEmbed })
      const rows = await leafChunks(id)
      expect(labels(rows)).toEqual(["slide 1", "slide 1", "slide 2", "slide 3", "slide 3"])
      expect(rows[1]!.content).toBe("Say hello and explain the exam format.")
      expect(rows[2]!.headingPath).toEqual(["Forgetting curve"])
    })

    it("Markdown: line ranges and heading paths", async () => {
      const id = await addFile("notes.md", "text/markdown", fixture("notes.md"))
      await rag.processMaterial(id, { embed: fakeEmbed })
      const rows = await leafChunks(id)
      const quick = rows.find((r) => r.content.includes("Quicksort picks"))!
      expect(quick.locator).toMatchObject({ kind: "line", start: 16, end: 18 })
      expect(quick.headingPath).toEqual(["Algorithms", "Sorting", "Quicksort"])
    })

    it("embeds heading path and document context, stores the raw chunk", async () => {
      const id = await addFile("notes.md", "text/markdown", fixture("notes.md"))
      const seen: string[] = []
      await rag.processMaterial(id, {
        embed: async (values) => {
          seen.push(...values)
          return fakeEmbed(values)
        },
      })
      const quickInput = seen.find((v) => v.includes("Quicksort picks"))!
      expect(quickInput).toContain("Algorithms > Sorting > Quicksort")
      expect(quickInput.startsWith("notes.md")).toBe(true)
      const rows = await leafChunks(id)
      expect(rows.find((r) => r.content.includes("Quicksort picks"))!.content).not.toContain("Algorithms >")
    })

    it("is idempotent: a second run embeds nothing", async () => {
      const id = await addFile("notes.md", "text/markdown", fixture("notes.md"))
      await rag.processMaterial(id, { embed: fakeEmbed })
      const before = (await leafChunks(id)).map((r) => r.id)
      const embed = vi.fn(fakeEmbed)
      await rag.processMaterial(id, { embed })
      expect(embed).not.toHaveBeenCalled()
      expect((await leafChunks(id)).map((r) => r.id)).toEqual(before)
    })

    it("re-chunks an old-layout material and keeps nothing stale", async () => {
      const id = await addFile("notes.md", "text/markdown", fixture("notes.md"))
      await seedLegacyChunks(id, 9, false)
      await rag.processMaterial(id, { embed: fakeEmbed })
      const rows = await leafChunks(id)
      expect(rows.every((r) => r.headingPath !== null)).toBe(true)
      expect(rows.every((r) => !r.id.includes("-old-"))).toBe(true)
    })
  })

  // ------------------------------------------------------------------ duplicates

  describe("duplicate chunks", () => {
    it("two overlapping runs of the same material end with one set of chunks", async () => {
      const id = await addFile("headings.pdf", "application/pdf", fixture("headings.pdf"))
      const slow: EmbedFn = async (values) => {
        await new Promise((r) => setTimeout(r, 120))
        return fakeEmbed(values)
      }
      const results = await Promise.allSettled([
        rag.processMaterial(id, { embed: slow }),
        rag.processMaterial(id, { embed: slow }),
        rag.processMaterial(id, { embed: slow }),
      ])
      expect(results.map((r) => r.status)).toEqual(["fulfilled", "fulfilled", "fulfilled"])
      const rows = await leafChunks(id)
      expect(rows).toHaveLength(3)
      const dupes = await db.execute(d.sql`
        SELECT count(*)::int AS n FROM (
          SELECT 1 FROM material_chunk WHERE material_id = ${id}
          GROUP BY material_id, coalesce(embedding_model, ''), level, chunk_index HAVING count(*) > 1
        ) t`)
      expect((dupes as unknown as Array<{ n: number }>)[0]!.n).toBe(0)
    })

    it("the unique index makes a repeated insert a no-op, also for summary rows without a model", async () => {
      const id = await addFile("notes.md", "text/markdown", fixture("notes.md"))
      const row = {
        materialId: id,
        chunkIndex: 0,
        content: "x",
        embedding: [1, 2, 3],
        embeddingModel: "fake:embed",
        level: 0,
      }
      expect(await chunksLib.insertChunkRows(db, [row])).toBe(1)
      expect(await chunksLib.insertChunkRows(db, [row])).toBe(0)
      const summary = { ...row, level: 1, embedding: null, embeddingModel: null }
      expect(await chunksLib.insertChunkRows(db, [summary])).toBe(1)
      expect(await chunksLib.insertChunkRows(db, [summary])).toBe(0)
      // A plain INSERT (the old code path) is rejected outright.
      await expect(
        db.insert(schema.materialChunk).values(summary)
      ).rejects.toThrow()
    })

    it("the migration's dedupe removes duplicates, repoints references and then builds the index", async () => {
      const id = await addFile("dupes.md", "text/markdown", Buffer.from("x"))
      await db.execute(d.sql`DROP INDEX IF EXISTS material_chunk_identity_uq`)
      const mk = (cid: string, idx: number, level: number, model: string | null, vec: number[] | null) => ({
        id: cid,
        materialId: id,
        chunkIndex: idx,
        content: `c${idx}`,
        embedding: vec,
        embeddingModel: model,
        level,
      })
      await db.insert(schema.materialChunk).values([
        mk("dd-0a", 0, 0, "p:m", null), // duplicate without a vector: loses
        mk("dd-0b", 0, 0, "p:m", [1, 2, 3]),
        mk("dd-0c", 0, 0, "p:m", [1, 2, 3]),
        mk("dd-1a", 1, 0, "p:m", [1, 2, 3]), // not duplicated
        mk("dd-s0", 0, 1, null, null), // summary rows with no model
        mk("dd-s1", 0, 1, null, null),
      ])
      await db
        .update(schema.materialChunk)
        .set({ parentChunkId: "dd-0c" })
        .where(d.eq(schema.materialChunk.id, "dd-1a"))
      await db.insert(schema.sourceRef).values({
        id: "dd-ref",
        userId: uid,
        moduleId: mod,
        ownerType: "item",
        ownerId: "i1",
        chunkId: "dd-0c",
        materialId: id,
      })

      const file = readFileSync(path.join(process.cwd(), "drizzle", "0046_powerful_doctor_strange.sql"), "utf8")
      const statements = file.split("--> statement-breakpoint").map((s) => s.trim())
      await db.transaction(async (tx) => {
        for (const statement of statements) await tx.execute(d.sql.raw(statement))
      })

      const rows = await db
        .select({ id: schema.materialChunk.id })
        .from(schema.materialChunk)
        .where(d.eq(schema.materialChunk.materialId, id))
        .orderBy(d.asc(schema.materialChunk.id))
      // dd-0a (no vector) and one of the two summary rows are gone; dd-0b is the keeper of idx 0.
      expect(rows.map((r) => r.id)).toEqual(["dd-0b", "dd-1a", "dd-s0"])
      const [ref] = await db.select().from(schema.sourceRef).where(d.eq(schema.sourceRef.id, "dd-ref"))
      expect(ref!.chunkId).toBe("dd-0b")
      const [child] = await db
        .select()
        .from(schema.materialChunk)
        .where(d.eq(schema.materialChunk.id, "dd-1a"))
      expect(child!.parentChunkId).toBe("dd-0b")
      const idx = await db.execute(
        d.sql`SELECT indexname FROM pg_indexes WHERE indexname = 'material_chunk_identity_uq'`
      )
      expect((idx as unknown as unknown[]).length).toBe(1)
    })
  })

  // ------------------------------------------------------------------ re-ingestion

  describe("re-ingestion job", () => {
    let reModule: string
    let n = 0
    beforeEach(async () => {
      reModule = `wp4-re-${++n}`
      await db
        .insert(schema.studyModule)
        .values({ id: reModule, semesterId: "wp4-sem", name: "R", status: "active", sortOrder: n })
    })

    async function job(id: string) {
      const row = await db.query.aiJob.findFirst({ where: d.eq(schema.aiJob.id, id) })
      return row!
    }

    it("enqueue creates an F01 ai_job, queues the worker job and joins an active one", async () => {
      const first = await reingest.enqueueReingest({ userId: uid, moduleId: reModule })
      expect(first.joined).toBe(false)
      expect(enqueueReingestJob).toHaveBeenCalledWith(first.jobId)
      const row = await job(first.jobId)
      expect(row).toMatchObject({
        function: "F01",
        status: "queued",
        userId: uid,
        moduleId: reModule,
        bossJobId: "boss-job-1",
      })
      const again = await reingest.enqueueReingest({ userId: uid, moduleId: reModule })
      expect(again).toEqual({ jobId: first.jobId, joined: true })
      expect(enqueueReingestJob).toHaveBeenCalledTimes(1)
      await reingest.cancelReingest(uid, first.jobId)
    })

    it("re-ingests a module with one failing and one missing material, then resumes", async () => {
      const okPdf = await addFile("headings.pdf", "application/pdf", fixture("headings.pdf"), reModule)
      const failEmbed = await addFile("notes.md", "text/markdown", fixture("notes.md"), reModule)
      const nanVector = await addFile("a.md", "text/markdown", Buffer.from("# A\n\nSome text of a.\n"), reModule)
      const missing = await addFile("gone.pdf", "application/pdf", fixture("headings.pdf"), reModule)
      await storage.deleteFile(
        (await db.query.material.findFirst({ where: d.eq(schema.material.id, missing) }))!.storagePath!
      )
      for (const id of [okPdf, failEmbed, nanVector, missing]) await seedLegacyChunks(id)

      const oldIds = async (id: string) =>
        (await db.select({ id: schema.materialChunk.id }).from(schema.materialChunk).where(d.eq(schema.materialChunk.materialId, id)))
          .map((r) => r.id)
          .sort()

      // Run 1: notes.md throws while embedding, a.md fails INSIDE the swap transaction.
      const flaky: ReingestEmbedFor = async (_u, materialId) => async (values) => {
        if (materialId === failEmbed) throw new Error("provider down")
        const res = await fakeEmbed(values)
        if (materialId === nanVector) res.embeddings[0] = [Number.NaN, 0, 0]
        return res
      }
      type ReingestEmbedFor = NonNullable<import("./reingest").ReingestDeps["embedFor"]>

      const { jobId } = await reingest.enqueueReingest({ userId: uid, moduleId: reModule })
      await reingest.runReingest(jobId, { embedFor: flaky, enqueueSummarize: enqueueSummarizeMaterial })

      let row = await job(jobId)
      expect(row.status).toBe("failed")
      expect(row.error).toMatch(/2 material\(s\) could not be re-indexed/)
      expect(row.progress).toMatchObject({ done: 4, total: 4 })
      expect(row.model).toBe("fake:embed")
      expect(row.startedAt).not.toBeNull()
      expect(row.finishedAt).not.toBeNull()
      const report = row.inputRef.params as {
        reindexed: number
        skipped: number
        missingOriginal: string[]
        failed: Array<{ materialId: string }>
      }
      expect(report.reindexed).toBe(1)
      expect(report.missingOriginal).toEqual([missing])
      expect(report.failed.map((f) => f.materialId).sort()).toEqual([failEmbed, nanVector].sort())

      // The good material was swapped; the others still have exactly their old chunks.
      const rows = await leafChunks(okPdf)
      expect(labels(rows)).toEqual(["p. 1", "pp. 2–3", "p. 3"])
      expect(await oldIds(okPdf)).not.toContain(`${okPdf}-old-0`)
      expect(enqueueSummarizeMaterial).toHaveBeenCalledWith(okPdf) // summary tree rebuild queued
      for (const id of [failEmbed, nanVector, missing]) {
        expect(await oldIds(id)).toEqual(
          [`${id}-old-0`, `${id}-old-1`, `${id}-old-2`, `${id}-old-sum`].sort()
        )
      }
      // The missing file is marked, not failed.
      const gone = await db.query.material.findFirst({ where: d.eq(schema.material.id, missing) })
      expect(gone!.extractionError).toMatch(/original file is missing/)
      expect(gone!.extractionStatus).toBe("ready")

      // Run 2 resumes: only what is still pending is touched; the done material is not re-embedded.
      const embedCalls: string[] = []
      const healthy: ReingestEmbedFor = async (_u, materialId) => async (values) => {
        embedCalls.push(materialId)
        return fakeEmbed(values)
      }
      const second = await reingest.enqueueReingest({ userId: uid, moduleId: reModule })
      expect(second.jobId).not.toBe(jobId) // the failed job released its dedupe key
      await reingest.runReingest(second.jobId, { embedFor: healthy, enqueueSummarize: enqueueSummarizeMaterial })

      row = await job(second.jobId)
      expect(row.status).toBe("completed")
      expect(row.progress).toMatchObject({ done: 3, total: 3 })
      expect(row.progress?.label).toMatch(/2 re-indexed, 1 skipped/)
      expect(new Set(embedCalls)).toEqual(new Set([failEmbed, nanVector]))
      const quick = (await leafChunks(failEmbed)).find((r) => r.content.includes("Quicksort picks"))!
      expect(quick.locator).toMatchObject({ kind: "line", start: 16, end: 18 })
      expect((await leafChunks(nanVector))[0]!.headingPath).toEqual(["A"])
      expect(await oldIds(missing)).toContain(`${missing}-old-0`) // still skipped, still intact

      // Run 3: nothing left except the permanently missing one.
      const third = await reingest.enqueueReingest({ userId: uid, moduleId: reModule })
      await reingest.runReingest(third.jobId, { embedFor: healthy, enqueueSummarize: enqueueSummarizeMaterial })
      expect((await job(third.jobId)).progress).toMatchObject({ done: 1, total: 1 })
    })

    it("never leaves a material without chunks while embedding is failing", async () => {
      const id = await addFile("notes.md", "text/markdown", fixture("notes.md"), reModule)
      await seedLegacyChunks(id, 4, true)
      const before = (await leafChunks(id)).map((r) => r.id)
      const observed: number[] = []
      const watching: NonNullable<import("./reingest").ReingestDeps["embedFor"]> = async () => async () => {
        const rows = (await db.execute(
          d.sql`SELECT count(*)::int AS n FROM material_chunk WHERE material_id = ${id}`
        )) as unknown as Array<{ n: number }>
        observed.push(rows[0]!.n)
        throw new Error("boom")
      }
      await expect(reingest.reingestMaterial(id, "fake:embed", { embedFor: watching })).rejects.toThrow("boom")
      expect(observed).toEqual([5]) // 4 leaves + 1 summary were still there during embedding
      expect((await leafChunks(id)).map((r) => r.id)).toEqual(before)
    })

    it("stops cleanly when the monthly token budget is used up, and resumes later", async () => {
      const ids = [
        await addFile("one.md", "text/markdown", Buffer.from("# One\n\nText one.\n"), reModule),
        await addFile("two.md", "text/markdown", Buffer.from("# Two\n\nText two.\n"), reModule),
        await addFile("three.md", "text/markdown", Buffer.from("# Three\n\nText three.\n"), reModule),
      ]
      for (const id of ids) await seedLegacyChunks(id, 2, false)
      ai.setting.monthlyTokenLimitPerUser = 1000
      // Every embedding call books 2000 tokens in the usage ledger, like runAi would.
      const costly: NonNullable<import("./reingest").ReingestDeps["embedFor"]> = async () => async (values) => {
        await db.insert(schema.aiUsageLog).values({
          userId: uid,
          model: "fake:embed",
          feature: "embedding",
          inputTokens: 2000,
          outputTokens: 0,
        })
        return fakeEmbed(values)
      }
      const { jobId } = await reingest.enqueueReingest({ userId: uid, moduleId: reModule })
      await reingest.runReingest(jobId, { embedFor: costly, enqueueSummarize: enqueueSummarizeMaterial })

      const row = await job(jobId)
      expect(row.status).toBe("failed")
      expect(row.error).toMatch(/Monthly AI usage limit reached after 1 of 3 materials/)
      expect(row.progress).toMatchObject({ done: 1, total: 3 })
      expect((await leafChunks(ids[0]!))[0]!.headingPath).toEqual(["One"])
      expect((await leafChunks(ids[1]!))[0]!.id).toBe(`${ids[1]}-old-0`)
      expect((await leafChunks(ids[2]!))[0]!.id).toBe(`${ids[2]}-old-0`)

      // Lift the cap: the next run does the remaining two.
      ai.setting.monthlyTokenLimitPerUser = 0
      const next = await reingest.enqueueReingest({ userId: uid, moduleId: reModule })
      await reingest.runReingest(next.jobId, { embedFor: costly, enqueueSummarize: enqueueSummarizeMaterial })
      expect(await job(next.jobId)).toMatchObject({ status: "completed", progress: { done: 2, total: 2 } })
      await db.delete(schema.aiUsageLog).where(d.eq(schema.aiUsageLog.userId, uid))
    })

    it("can be canceled between materials", async () => {
      const ids = [
        await addFile("c1.md", "text/markdown", Buffer.from("# C1\n\nText.\n"), reModule),
        await addFile("c2.md", "text/markdown", Buffer.from("# C2\n\nText.\n"), reModule),
      ]
      for (const id of ids) await seedLegacyChunks(id, 2, false)
      const { jobId } = await reingest.enqueueReingest({ userId: uid, moduleId: reModule })
      const cancelling: NonNullable<import("./reingest").ReingestDeps["embedFor"]> = async () => async (values) => {
        await reingest.cancelReingest(uid, jobId) // the user clicks cancel during the first material
        return fakeEmbed(values)
      }
      await reingest.runReingest(jobId, { embedFor: cancelling, enqueueSummarize: enqueueSummarizeMaterial })
      const row = await job(jobId)
      expect(row.status).toBe("canceled")
      expect((await leafChunks(ids[0]!))[0]!.headingPath).toEqual(["C1"]) // finished its material
      expect((await leafChunks(ids[1]!))[0]!.id).toBe(`${ids[1]}-old-0`) // never started
    })

    it("fails the job clearly when no embedding model is configured", async () => {
      const id = await addFile("n.md", "text/markdown", Buffer.from("# N\n\nText.\n"), reModule)
      await seedLegacyChunks(id, 1, false)
      ai.setting.defaultEmbeddingModel = null
      const { jobId } = await reingest.enqueueReingest({ userId: uid, moduleId: reModule })
      await reingest.runReingest(jobId, { embedFor: async () => fakeEmbed })
      expect(await job(jobId)).toMatchObject({ status: "failed", error: "No embedding model is configured." })
      expect((await leafChunks(id))[0]!.id).toBe(`${id}-old-0`)
    })

    it("re-chunks images and recordings from their stored text without a paid call", async () => {
      const id = await addFile("scan.png", "image/png", Buffer.from("not really a png"), reModule)
      const textPath = await storage.saveText(uid, `${id}.txt`, "Recognised text of the image.")
      await db
        .update(schema.material)
        .set({ textStoragePath: textPath, charCount: 29 })
        .where(d.eq(schema.material.id, id))
      await seedLegacyChunks(id, 1, false)
      const { jobId } = await reingest.enqueueReingest({ userId: uid, moduleId: reModule })
      await reingest.runReingest(jobId, { embedFor: async () => fakeEmbed, enqueueSummarize: enqueueSummarizeMaterial })
      const rows = await leafChunks(id)
      expect(rows).toHaveLength(1)
      expect(rows[0]).toMatchObject({ content: "Recognised text of the image.", locator: null, headingPath: [] })
      expect((await job(jobId)).status).toBe("completed")
      // No sidecar existed; one was written so the next run does not need the file's text twice.
      expect((await sidecar.readSidecar(textPath))?.extractor).toBe("image")
    })
  })

  // ------------------------------------------------------------------ terminal failures

  describe("terminal failures", () => {
    it("ends an in-flight material as failed with a reason, and leaves finished ones alone", async () => {
      const stuck = await addFile("s.md", "text/markdown", Buffer.from("x"))
      await db.update(schema.material).set({ extractionStatus: "embedding" }).where(d.eq(schema.material.id, stuck))
      const done = await addFile("r.md", "text/markdown", Buffer.from("x"))
      await db.update(schema.material).set({ extractionStatus: "ready" }).where(d.eq(schema.material.id, done))
      const specific = await addFile("f.md", "text/markdown", Buffer.from("x"))
      await db
        .update(schema.material)
        .set({ extractionStatus: "failed", extractionError: "File too large" })
        .where(d.eq(schema.material.id, specific))

      for (const id of [stuck, done, specific]) await terminal.failStuckMaterial(id)

      const get = (id: string) => db.query.material.findFirst({ where: d.eq(schema.material.id, id) })
      expect(await get(stuck)).toMatchObject({ extractionStatus: "failed", extractionError: terminal.EMBED_DEAD_REASON })
      expect((await get(done))!.extractionStatus).toBe("ready")
      expect((await get(specific))!.extractionError).toBe("File too large")
    })

    it("releases a material stuck in summarizing and a stuck re-ingestion job", async () => {
      const id = await addFile("sum.md", "text/markdown", Buffer.from("x"))
      await db.update(schema.material).set({ extractionStatus: "summarizing" }).where(d.eq(schema.material.id, id))
      await terminal.releaseSummarizingMaterial(id)
      expect(await db.query.material.findFirst({ where: d.eq(schema.material.id, id) })).toMatchObject({
        extractionStatus: "ready",
      })

      const [job] = await db
        .insert(schema.aiJob)
        .values({ userId: uid, function: "F01", inputRef: { kind: "module", ids: [] }, status: "running" })
        .returning()
      await terminal.failStuckReingestJob(job!.id)
      const after = await db.query.aiJob.findFirst({ where: d.eq(schema.aiJob.id, job!.id) })
      expect(after).toMatchObject({ status: "failed" })
      expect(after!.error).toMatch(/stopped unexpectedly/)
    })
  })

  // ------------------------------------------------------------------ zip bomb in the unpack job

  describe("unpackZip", () => {
    it("refuses an archive whose headers declare a bomb, before inflating anything", async () => {
      const unpack = await import("@/lib/jobs/unpack-zip")
      const zip = zipSync({ "big.txt": strToU8("tiny") })
      const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength)
      for (let i = 0; i < zip.length - 4; i++) {
        const sig = view.getUint32(i, true)
        if (sig === 0x04034b50) view.setUint32(i + 22, 3_000_000_000, true)
        if (sig === 0x02014b50) view.setUint32(i + 24, 3_000_000_000, true)
      }
      const zipPath = await storage.saveFile(uid, "bomb.zip", Buffer.from(zip))
      const started = Date.now()
      await unpack.unpackZip({
        userId: uid,
        moduleId: mod,
        parentFolderId: null,
        zipStoragePath: zipPath,
        zipName: "bomb.zip",
      })
      expect(Date.now() - started).toBeLessThan(2000)
      const failed = await db.query.material.findFirst({
        where: d.and(d.eq(schema.material.userId, uid), d.eq(schema.material.name, "bomb.zip")),
      })
      expect(failed).toMatchObject({ extractionStatus: "failed" })
      expect(failed!.extractionError).toMatch(/too large when uncompressed/)
      expect(enqueueEmbedMaterial).not.toHaveBeenCalled()
    })
  })

  it("exposes the embed helper used by both paths", () => {
    expect(EMBED.EMBED_BATCH).toBeGreaterThan(0)
  })
})
