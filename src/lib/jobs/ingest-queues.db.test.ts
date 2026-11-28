/**
 * Real pg-boss against a real Postgres: the ingestion queues carry an explicit
 * lease and heartbeat, and a job that fails for good ends up in its dead-letter
 * queue, where the worker turns a stuck material into a `failed` one. Skipped
 * unless RUN_DB_TESTS=1:
 *
 *   RUN_DB_TESTS=1 DATABASE_URL=postgres://study:pw@localhost:55432/study \
 *     npx vitest run src/lib/jobs/ingest-queues.db.test.ts
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"

const RUN = process.env.RUN_DB_TESTS === "1"

vi.mock("server-only", () => ({}))
vi.mock("@/lib/env", () => ({ env: { DATABASE_URL: process.env.DATABASE_URL } }))
// The embed worker always fails: the material can never be embedded.
const processMaterial = vi.fn(async () => {
  throw new Error("embedding provider unreachable")
})
vi.mock("@/lib/ai/rag", () => ({ processMaterial }))

describe.skipIf(!RUN)("ingestion queues (real pg-boss)", () => {
  let jobs: typeof import("./index")
  let db: typeof import("@/db").db
  let schema: typeof import("@/db/schema")
  let d: typeof import("drizzle-orm")
  let boss: Awaited<ReturnType<typeof import("./index").startDedicatedWorker>>
  const uid = "wp4-queue-user"

  beforeAll(async () => {
    process.env.WORKERS_IN_PROCESS = "false"
    jobs = await import("./index")
    ;({ db } = await import("@/db"))
    schema = await import("@/db/schema")
    d = await import("drizzle-orm")
    await db.delete(schema.user).where(d.eq(schema.user.id, uid))
    await db.insert(schema.user).values({ id: uid, name: "Q", email: "q@x.de", emailVerified: true })
    await db.insert(schema.degreeProgram).values({ id: "wp4q-prog", userId: uid, name: "P", gradingSystem: "german", sortOrder: 0, thesisMaxAttempts: 1 })
    await db.insert(schema.semester).values({ id: "wp4q-sem", programId: "wp4q-prog", name: "S", sortOrder: 0 })
    await db.insert(schema.studyModule).values({ id: "wp4q-mod", semesterId: "wp4q-sem", name: "M", status: "active", sortOrder: 0 })
    boss = await jobs.startDedicatedWorker()
  }, 60_000)

  afterAll(async () => {
    if (!RUN) return
    await boss?.stop({ graceful: false }).catch(() => {})
    await db.delete(schema.user).where(d.eq(schema.user.id, uid))
  })

  async function newMaterial(id: string, status: "embedding" | "pending") {
    await db.insert(schema.material).values({
      id,
      userId: uid,
      moduleId: "wp4q-mod",
      kind: "file",
      name: `${id}.pdf`,
      storagePath: `${uid}/${id}.pdf`,
      extractionStatus: status,
    })
  }

  async function waitFor<T>(fn: () => Promise<T | null | undefined | false>, ms = 40_000): Promise<T> {
    const end = Date.now() + ms
    for (;;) {
      const value = await fn()
      if (value) return value
      if (Date.now() > end) throw new Error("timed out")
      await new Promise((r) => setTimeout(r, 500))
    }
  }

  it("creates each ingestion queue with its dead-letter queue", async () => {
    for (const [queue, dead] of [
      [jobs.QUEUE_EMBED_MATERIAL, jobs.QUEUE_EMBED_MATERIAL_DEAD],
      [jobs.QUEUE_SUMMARIZE_MATERIAL, jobs.QUEUE_SUMMARIZE_MATERIAL_DEAD],
      [jobs.QUEUE_REINGEST_MATERIALS, jobs.QUEUE_REINGEST_MATERIALS_DEAD],
    ] as const) {
      expect((await boss.getQueue(queue))?.deadLetter).toBe(dead)
    }
  })

  it("stores an explicit lease and heartbeat on enqueued ingestion jobs", async () => {
    await newMaterial("wp4q-lease", "pending")
    await jobs.enqueueEmbedMaterial("wp4q-lease")
    const rows = (await db.execute(d.sql`
      SELECT expire_seconds AS expire, heartbeat_seconds AS heartbeat, retry_limit AS retries
      FROM pgboss.job WHERE name = ${jobs.QUEUE_EMBED_MATERIAL} AND data->>'materialId' = 'wp4q-lease'
      ORDER BY created_on DESC LIMIT 1`)) as unknown as Array<{ expire: number; heartbeat: number; retries: number }>
    expect(rows[0]).toEqual({ expire: 7200, heartbeat: 180, retries: 5 }) // pg-boss default expiry is 900
  })

  it("moves a material whose embedding finally failed to `failed` through the dead-letter queue", async () => {
    await newMaterial("wp4q-dead", "embedding")
    // No retries: the first failure is the final one.
    await boss.send(jobs.QUEUE_EMBED_MATERIAL, { materialId: "wp4q-dead" }, { retryLimit: 0, ...jobs.INGEST_LEASE.embed })

    const material = await waitFor(async () => {
      const row = await db.query.material.findFirst({ where: d.eq(schema.material.id, "wp4q-dead") })
      return row?.extractionStatus === "failed" ? row : null
    })
    expect(processMaterial).toHaveBeenCalledWith("wp4q-dead")
    expect(material.extractionError).toMatch(/did not finish after several attempts/)
  }, 60_000)
})
