import "server-only"
import { and, asc, eq, inArray, isNotNull, notInArray, sql } from "drizzle-orm"
import { db } from "@/db"
import { aiJob, material, materialChunk } from "@/db/schema"
import { populateAnn } from "@/lib/ai/ann"
import { contextHeaderFor } from "@/lib/ai/rag"
import { isOverLimit } from "@/lib/ai/usage"
import type { AiJobInputRef, AiJobUsage } from "@/lib/model"
import { getSetting } from "@/lib/settings"
import { chunkSegments } from "./chunker"
import { insertChunkRows, toLeafRows } from "./chunks"
import {
  defaultEmbedFn,
  embedInputFor,
  EMBED_BATCH,
  recordEmbeddingAudit,
  type EmbedFn,
} from "./embed"
import { ensureExtraction } from "./extraction"

/**
 * Re-ingestion of existing materials (F01): 1.x chunks have no locator and no
 * heading path. The job re-extracts every such material from its stored original
 * file, re-chunks it and swaps the material's chunks in ONE transaction, so a
 * material is never without chunks: embedding happens first and in memory, the
 * old rows are only deleted in the same transaction that inserts the new ones.
 *
 * Properties (all covered by `reingest.db.test.ts`):
 * - Resumable and idempotent. What is left to do is derived from the data, not
 *   from job state: a material is pending while it has a leaf chunk with a null
 *   `heading_path` (the chunker always writes an array, 1.x never did). A later
 *   run, or a pg-boss retry, simply continues with what is still pending.
 * - Per module (or per user), cancellable between materials, progress in `ai_job`.
 * - Budget-aware: embeddings go through the normal usage ledger, and the job
 *   stops cleanly before the next material once the user's monthly cap is hit.
 * - A material whose original file is missing is marked and skipped; it does not
 *   fail the job. A failing material keeps its old chunks and is reported.
 * - Image OCR and audio transcription are never re-run (they cost tokens): those
 *   materials are re-chunked from their stored text and keep an unknown locator.
 */

const FUNCTION_ID = "F01"
/** Stop the job when this many materials in a row fail (provider down, bad key). */
const MAX_CONSECUTIVE_FAILURES = 3
/** Rows per INSERT inside the swap transaction. */
const INSERT_BATCH = 200
const MAX_REPORTED_FAILURES = 50

export const MISSING_ORIGINAL_NOTE =
  "Re-indexing skipped: the original file is missing from storage. Existing search data is unchanged."

export type ReingestReport = {
  force: boolean
  reindexed: number
  skipped: number
  missingOriginal: string[]
  failed: Array<{ materialId: string; error: string }>
}

export type ReingestDeps = {
  /** Embedding provider factory; the seam tests replace. */
  embedFor?: (userId: string, materialId: string, embeddingRef: string) => Promise<EmbedFn>
  /** Queues the summary tree rebuild after a swap. */
  enqueueSummarize?: (materialId: string) => Promise<void>
}

function dedupeKeyFor(userId: string, moduleId?: string | null): string {
  return `${FUNCTION_ID}:reingest:${userId}:${moduleId ?? "all"}`
}

/**
 * Creates the `ai_job` row and queues the worker job. Joins the active job of
 * the same scope (double clicks, retries) instead of starting a second one.
 * Nothing calls this automatically.
 */
export async function enqueueReingest(input: {
  userId: string
  moduleId?: string | null
  /** Also re-ingest materials that already have 2.0 chunks. */
  force?: boolean
}): Promise<{ jobId: string; joined: boolean }> {
  const { userId, moduleId = null, force = false } = input
  const dedupeKey = dedupeKeyFor(userId, moduleId)
  const inputRef: AiJobInputRef = {
    kind: "module",
    ids: moduleId ? [moduleId] : [],
    params: { force, scope: moduleId ? "module" : "user" },
  }
  const [created] = await db
    .insert(aiJob)
    .values({ userId, moduleId, function: FUNCTION_ID, inputRef, dedupeKey })
    .onConflictDoNothing()
    .returning({ id: aiJob.id })
  if (!created) {
    const [active] = await db
      .select({ id: aiJob.id })
      .from(aiJob)
      .where(and(eq(aiJob.dedupeKey, dedupeKey), inArray(aiJob.status, ["queued", "running"])))
      .limit(1)
    if (active) return { jobId: active.id, joined: true }
    // The active job finished between the insert and the lookup: start fresh.
    return enqueueReingest(input)
  }
  try {
    const { enqueueReingestJob } = await import("@/lib/jobs")
    const bossJobId = await enqueueReingestJob(created.id)
    if (bossJobId) await db.update(aiJob).set({ bossJobId }).where(eq(aiJob.id, created.id))
  } catch (error) {
    await db
      .update(aiJob)
      .set({
        status: "failed",
        finishedAt: new Date(),
        error: "The re-indexing job could not be scheduled.",
      })
      .where(eq(aiJob.id, created.id))
    throw error
  }
  return { jobId: created.id, joined: false }
}

/** Cancels a queued or running re-ingestion; a running one stops before its next material. */
export async function cancelReingest(userId: string, jobId: string): Promise<boolean> {
  const rows = await db
    .update(aiJob)
    .set({ status: "canceled", finishedAt: new Date() })
    .where(
      and(
        eq(aiJob.id, jobId),
        eq(aiJob.userId, userId),
        eq(aiJob.function, FUNCTION_ID),
        inArray(aiJob.status, ["queued", "running"])
      )
    )
    .returning({ id: aiJob.id, bossJobId: aiJob.bossJobId })
  const row = rows[0]
  if (!row) return false
  if (row.bossJobId) {
    try {
      const { getBoss, QUEUE_REINGEST_MATERIALS } = await import("@/lib/jobs")
      await (await getBoss()).cancel(QUEUE_REINGEST_MATERIALS, row.bossJobId)
    } catch {
      // The worker re-checks the job status before every material anyway.
    }
  }
  return true
}

/** Ids of the materials that still need re-ingestion, oldest first. */
export async function findPendingMaterialIds(args: {
  userId: string
  moduleId?: string | null
  force?: boolean
}): Promise<string[]> {
  const { userId, moduleId, force } = args
  const hasOldChunk = force
    ? sql`EXISTS (SELECT 1 FROM ${materialChunk} c WHERE c.material_id = ${material.id} AND c.level = 0)`
    : sql`EXISTS (SELECT 1 FROM ${materialChunk} c WHERE c.material_id = ${material.id} AND c.level = 0 AND c.heading_path IS NULL)`
  const rows = await db
    .select({ id: material.id })
    .from(material)
    .where(
      and(
        eq(material.userId, userId),
        eq(material.kind, "file"),
        isNotNull(material.storagePath),
        moduleId ? eq(material.moduleId, moduleId) : undefined,
        // A material still being processed gets 2.0 chunks from that run anyway.
        notInArray(material.extractionStatus, ["pending", "extracting", "embedding"]),
        hasOldChunk
      )
    )
    .orderBy(asc(material.createdAt), asc(material.id))
  return rows.map((r) => r.id)
}

type Outcome =
  | { kind: "reindexed"; chunks: number; inputTokens: number }
  | { kind: "missing-original" }
  | { kind: "skipped"; reason: string }

/**
 * Re-extracts, re-chunks and re-embeds one material, then swaps its chunks in one
 * transaction. Throws on failure; nothing of the old chunks is touched then.
 */
export async function reingestMaterial(
  materialId: string,
  embeddingRef: string,
  deps: ReingestDeps = {}
): Promise<Outcome> {
  const row = await db.query.material.findFirst({ where: eq(material.id, materialId) })
  if (!row || row.kind !== "file" || !row.storagePath) {
    return { kind: "skipped", reason: "Not a stored file." }
  }

  const extraction = await ensureExtraction(row, { refresh: true })
  if (!extraction.ok) {
    if (extraction.reason === "missing-original") {
      await db
        .update(material)
        .set({ extractionError: MISSING_ORIGINAL_NOTE })
        .where(eq(material.id, materialId))
      return { kind: "missing-original" }
    }
    return { kind: "skipped", reason: extraction.skipReason ?? "No text to index." }
  }
  const chunks = chunkSegments(extraction.segments)
  if (chunks.length === 0) return { kind: "skipped", reason: "No text to index." }

  // 1. Embed everything first, in memory. A failure here changes nothing.
  const header = contextHeaderFor(row)
  const embedder = await (deps.embedFor ?? defaultEmbedFn)(row.userId, materialId, embeddingRef)
  const vectors: number[][] = []
  let inputTokens = 0
  for (let start = 0; start < chunks.length; start += EMBED_BATCH) {
    const batch = chunks.slice(start, start + EMBED_BATCH)
    const res = await embedder(batch.map((c) => embedInputFor(c, header)))
    if (res.embeddings.length !== batch.length) {
      throw new Error(`Embedding returned ${res.embeddings.length} vectors for ${batch.length} chunks`)
    }
    vectors.push(...res.embeddings)
    inputTokens += res.inputTokens
  }
  const rows = toLeafRows({
    materialId,
    chunks,
    embeddings: vectors,
    embeddingRef,
    contextHeader: header,
  })

  // 2. Swap in one transaction. The row lock keeps a concurrent processMaterial
  //    run (which updates the same row) from interleaving with the swap.
  await db.transaction(async (tx) => {
    await tx.execute(sql`SELECT 1 FROM ${material} WHERE ${material.id} = ${materialId} FOR UPDATE`)
    await tx.delete(materialChunk).where(eq(materialChunk.materialId, materialId))
    for (let i = 0; i < rows.length; i += INSERT_BATCH) {
      await insertChunkRows(tx, rows.slice(i, i + INSERT_BATCH))
    }
    await tx
      .update(material)
      .set({ chunksTotal: rows.length, chunksEmbedded: rows.length, extractionError: null })
      .where(eq(material.id, materialId))
  })

  await populateAnn(materialId, embeddingRef)
  await recordEmbeddingAudit(row.userId, materialId, embeddingRef, rows.length, inputTokens)
  // The summary tree was built from the old chunks and went with them: rebuild it
  // (the stored document summary is kept, so only the section nodes are redone).
  try {
    const enqueue =
      deps.enqueueSummarize ?? (await import("@/lib/jobs")).enqueueSummarizeMaterial
    await enqueue(materialId)
  } catch (error) {
    console.error("[reingest] could not queue the summary rebuild", materialId, error)
  }
  return { kind: "reindexed", chunks: rows.length, inputTokens }
}

async function writeProgress(
  job: { id: string; inputRef: AiJobInputRef },
  progress: { done: number; total: number; label: string },
  report: ReingestReport,
  usage: AiJobUsage
): Promise<void> {
  await db
    .update(aiJob)
    .set({
      progress,
      usage,
      inputRef: { ...job.inputRef, params: { ...job.inputRef.params, ...report } },
    })
    .where(eq(aiJob.id, job.id))
}

/**
 * Worker entry point. Safe to run again after any interruption: what remains is
 * recomputed from the data.
 */
export async function runReingest(jobId: string, deps: ReingestDeps = {}): Promise<void> {
  const job = await db.query.aiJob.findFirst({ where: eq(aiJob.id, jobId) })
  if (!job || job.function !== FUNCTION_ID || !job.userId) return
  if (job.status === "completed" || job.status === "canceled" || job.status === "failed") return

  const userId = job.userId
  const moduleId = job.moduleId
  const force = job.inputRef.params?.force === true
  const finish = (status: "completed" | "failed", error: string | null) =>
    db
      .update(aiJob)
      .set({ status, error, finishedAt: new Date() })
      .where(and(eq(aiJob.id, jobId), eq(aiJob.status, "running")))

  await db
    .update(aiJob)
    .set({ status: "running", startedAt: job.startedAt ?? new Date(), error: null })
    .where(eq(aiJob.id, jobId))

  const ai = await getSetting("ai")
  const embeddingRef = ai?.defaultEmbeddingModel
  if (!embeddingRef) {
    await finish("failed", "No embedding model is configured.")
    return
  }
  await db.update(aiJob).set({ model: embeddingRef }).where(eq(aiJob.id, jobId))

  const pending = await findPendingMaterialIds({ userId, moduleId, force })
  const report: ReingestReport = { force, reindexed: 0, skipped: 0, missingOriginal: [], failed: [] }
  const usage: AiJobUsage = { inputTokens: 0, outputTokens: 0, calls: 0 }
  let done = 0
  let consecutiveFailures = 0
  const total = pending.length
  await writeProgress(job, { done, total, label: `Re-indexing 0 of ${total} materials` }, report, usage)

  for (const materialId of pending) {
    const current = await db.query.aiJob.findFirst({
      where: eq(aiJob.id, jobId),
      columns: { status: true },
    })
    if (current?.status === "canceled") return

    if (await isOverLimit(userId)) {
      await writeProgress(job, { done, total, label: "Paused: monthly AI usage limit reached" }, report, usage)
      await finish(
        "failed",
        `Monthly AI usage limit reached after ${done} of ${total} materials. Start the re-indexing again to continue.`
      )
      return
    }

    try {
      const outcome = await reingestMaterial(materialId, embeddingRef, deps)
      consecutiveFailures = 0
      if (outcome.kind === "reindexed") {
        report.reindexed++
        usage.inputTokens += outcome.inputTokens
        usage.calls += Math.ceil(outcome.chunks / EMBED_BATCH)
      } else if (outcome.kind === "missing-original") {
        report.skipped++
        report.missingOriginal.push(materialId)
      } else {
        report.skipped++
      }
    } catch (error) {
      consecutiveFailures++
      const message = error instanceof Error ? error.message : String(error)
      console.error("[reingest] material failed", materialId, error)
      if (report.failed.length < MAX_REPORTED_FAILURES) {
        report.failed.push({ materialId, error: message.slice(0, 300) })
      }
    }
    done++
    await writeProgress(job, { done, total, label: `Re-indexing ${done} of ${total} materials` }, report, usage)
    if (consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) {
      await finish(
        "failed",
        `Stopped after ${MAX_CONSECUTIVE_FAILURES} failures in a row (${report.failed.at(-1)?.error ?? "unknown error"}). Start the re-indexing again to continue.`
      )
      return
    }
  }

  if (report.failed.length > 0) {
    await finish(
      "failed",
      `${report.failed.length} material(s) could not be re-indexed and keep their old chunks. Start the re-indexing again to retry them.`
    )
    return
  }
  const missing = report.missingOriginal.length
  await writeProgress(job, {
      done,
      total,
      label: missing
        ? `Done: ${report.reindexed} re-indexed, ${missing} skipped (original file missing)`
        : `Done: ${report.reindexed} re-indexed`,
    }, report, usage)
  await finish("completed", null)
}
