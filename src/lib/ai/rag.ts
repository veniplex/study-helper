import "server-only"
import { embed } from "ai"
import { and, eq, inArray, sql, type SQL } from "drizzle-orm"
import { db } from "@/db"
import { material, materialChunk, type ExtractionStatus } from "@/db/schema"
import type { ChunkLocator } from "@/lib/model"
import { getSetting } from "@/lib/settings"
import { chunkSegments } from "@/lib/ingest/chunker"
import { chunkUnchanged, insertChunkRows, toLeafRows } from "@/lib/ingest/chunks"
import {
  defaultEmbedFn,
  embedInputFor,
  EMBED_BATCH,
  recordEmbeddingAudit,
  type EmbedFn,
} from "@/lib/ingest/embed"
import { ensureExtraction } from "@/lib/ingest/extraction"
import type { Chunk } from "@/lib/ingest/types"
import { getEmbeddingModel, getLanguageModel, resolveModelForUser } from "./registry"
import { runAi } from "./run"
import { isOverLimit } from "./usage"
import { annDimensionFor, populateAnn } from "./ann"
import { STORED_TSV_CONFIG, type TextSearchConfig } from "@/lib/retrieval/text-config"

/**
 * Chunks plain text without any position information (one unknown-locator
 * segment). Kept for callers that only have text, such as the summary fallback;
 * ingestion proper chunks structured segments (`chunkSegments`).
 */
export function chunkText(text: string): string[] {
  return chunkSegments([{ text, kind: "text", locator: null }]).map((c) => c.content)
}

async function setStatus(
  materialId: string,
  status: ExtractionStatus,
  extra: { extractionError?: string | null } = {}
): Promise<void> {
  await db
    .update(material)
    .set({ extractionStatus: status, ...extra })
    .where(eq(material.id, materialId))
}

/** Document context embedded with every chunk (title + summary when available). */
export function contextHeaderFor(row: { name: string; summary: string | null }): string {
  return [row.name, row.summary].filter(Boolean).join(" — ").slice(0, 500)
}

export type ProcessDeps = {
  /** Replaces the embedding provider call (tests). */
  embed?: EmbedFn
}

/**
 * Extracts, chunks and embeds a material. Idempotent and resumable:
 * - extraction runs once and is stored (plain text + structured segments);
 *   re-runs reuse it instead of re-OCR-ing / re-transcribing (which cost tokens),
 * - embedding runs in bounded batches, skipping chunks already stored for the
 *   active model, so a retried job resumes where it left off,
 * - every chunk insert is conflict-safe, so overlapping runs cannot duplicate.
 * Extraction always runs (feeds search); embedding only when a default embedding
 * model is configured.
 */
export async function processMaterial(
  materialId: string,
  deps: ProcessDeps = {}
): Promise<"ready" | "skipped"> {
  const row = await db.query.material.findFirst({ where: eq(material.id, materialId) })
  if (!row || row.kind !== "file" || !row.storagePath) return "skipped"

  try {
    const extraction = await ensureExtraction(row)
    if (!extraction.ok) {
      await setStatus(materialId, "skipped", {
        extractionError: extraction.reason === "no-text" ? (extraction.skipReason ?? null) : null,
      })
      return "skipped"
    }

    const ai = await getSetting("ai")
    const embeddingRef = ai?.defaultEmbeddingModel
    if (!embeddingRef) {
      await setStatus(materialId, "ready")
      return "ready"
    }

    // Gate the (paid) embedding pass on the user's monthly AI cap. Ingest is
    // user-initiated, so a user at their limit simply gets no embeddings until
    // they're back under it — retryable via retryMaterialProcessing. Extraction
    // already ran, so lexical (full-text) search still covers this material.
    if (await isOverLimit(row.userId)) {
      await setStatus(materialId, "skipped", {
        extractionError:
          "Monthly AI usage limit reached — embedding skipped. Retry when under the limit.",
      })
      return "skipped"
    }

    // Contextual retrieval: situate each chunk in its document (title + summary
    // when available) so ambiguous chunks retrieve better.
    const chunks = chunkSegments(extraction.segments)
    await embedMaterialText(
      row.userId,
      materialId,
      chunks,
      embeddingRef,
      contextHeaderFor(row),
      deps.embed
    )
    await setStatus(materialId, "ready")
    return "ready"
  } catch (error) {
    console.error("[rag] processMaterial failed", materialId, error)
    await setStatus(materialId, "failed", {
      extractionError:
        error instanceof Error ? error.message.slice(0, 500) : String(error).slice(0, 500),
    })
    throw error
  }
}

/**
 * Embeds and stores a material's leaf chunks incrementally (batched,
 * resumable). Chunks already stored for the active model with identical content,
 * locator and heading path are kept; anything else of this model's leaf chunks is
 * removed first, then the missing ones are inserted conflict-safely.
 */
export async function embedMaterialText(
  userId: string,
  materialId: string,
  chunks: Chunk[],
  embeddingRef: string,
  contextHeader = "",
  embedFn?: EmbedFn
): Promise<void> {
  await db
    .update(material)
    .set({ extractionStatus: "embedding", chunksTotal: chunks.length, chunksEmbedded: 0 })
    .where(eq(material.id, materialId))
  if (chunks.length === 0) return

  const leafOfModel = and(
    eq(materialChunk.materialId, materialId),
    eq(materialChunk.embeddingModel, embeddingRef),
    eq(materialChunk.level, 0)
  )
  // Which leaf chunks are already stored for the active model? (resumability)
  const existing = await db
    .select({
      id: materialChunk.id,
      chunkIndex: materialChunk.chunkIndex,
      content: materialChunk.content,
      locator: materialChunk.locator,
      headingPath: materialChunk.headingPath,
    })
    .from(materialChunk)
    .where(leafOfModel)
  const done = new Set<number>()
  const stale: string[] = []
  for (const row of existing) {
    const chunk = chunks[row.chunkIndex]
    if (chunk && !done.has(row.chunkIndex) && chunkUnchanged(row, chunk)) done.add(row.chunkIndex)
    else stale.push(row.id)
  }
  // If the chunk layout changed (e.g. chunker tuning), redo those chunks only.
  if (stale.length > 0) {
    await db.delete(materialChunk).where(inArray(materialChunk.id, stale))
  }

  const embedder = embedFn ?? (await defaultEmbedFn(userId, materialId, embeddingRef))
  let embeddedCount = done.size
  let totalInput = 0
  let newlyEmbedded = 0

  for (let start = 0; start < chunks.length; start += EMBED_BATCH) {
    const batch = chunks.slice(start, start + EMBED_BATCH).filter((c) => !done.has(c.chunkIndex))
    if (batch.length === 0) continue

    // Embed the contextualized text (header + heading trail + chunk); store the raw chunk.
    const { embeddings, inputTokens } = await embedder(
      batch.map((c) => embedInputFor(c, contextHeader))
    )
    if (embeddings.length !== batch.length) {
      throw new Error(`Embedding returned ${embeddings.length} vectors for ${batch.length} chunks`)
    }
    totalInput += inputTokens
    newlyEmbedded += batch.length

    await insertChunkRows(
      db,
      toLeafRows({ materialId, chunks: batch, embeddings, embeddingRef, contextHeader })
    )
    embeddedCount += batch.length
    await db
      .update(material)
      .set({ chunksEmbedded: embeddedCount })
      .where(eq(material.id, materialId))
  }

  await recordEmbeddingAudit(userId, materialId, embeddingRef, newlyEmbedded, totalInput)

  // Keep the ANN index column current (no-op unless an admin built it).
  await populateAnn(materialId, embeddingRef)
}


/**
 * A retrieved chunk with everything needed to cite it. `chunkId` is null only
 * for raw material excerpts that are not chunks (`getModuleMaterialSample`).
 * `locator` and `headingPath` are null for summary rows (level > 0) and for
 * leaf chunks created before 2.0 (until re-ingestion rewrites them).
 */
export type RagHit = {
  content: string
  materialName: string
  materialId: string
  similarity: number
  chunkId: string | null
  /** 0 = leaf chunk of the raw text, > 0 = summary row. */
  level: number
  locator: ChunkLocator | null
  headingPath: string[] | null
}

type ChunkRef = Pick<RagHit, "level" | "locator" | "headingPath">

type ScoredRow = ChunkRef & {
  id: string
  content: string
  materialName: string
  materialId: string
  similarity: number
}

function hitOf(r: Omit<ScoredRow, "similarity">, similarity: number): RagHit {
  return {
    content: r.content,
    materialName: r.materialName,
    materialId: r.materialId,
    similarity,
    chunkId: r.id,
    level: r.level,
    locator: r.locator,
    headingPath: r.headingPath,
  }
}

/**
 * Reciprocal Rank Fusion of a vector ranking and a lexical ranking. Each list
 * contributes 1/(K+rank); items appearing in both rise to the top. This makes
 * retrieval robust to the vector model missing exact terms/acronyms/formulae
 * (which lexical catches) and vice-versa.
 */
/**
 * Vector-only hits below this cosine similarity are cut before fusion: nearest-
 * neighbour search always returns *something*, even for a query the corpus
 * doesn't cover, and those noise chunks would otherwise flow into prompts.
 * Deliberately conservative (clearly-unrelated territory across common
 * embedding models); hits that also match lexically are never cut — a term
 * match is real signal regardless of the cosine value.
 */
const MIN_VECTOR_SIMILARITY = 0.15

function rrfFuse(
  vector: ScoredRow[],
  lexical: Omit<ScoredRow, "similarity">[],
  limit: number
): RagHit[] {
  const K = 60
  const lexicalIds = new Set(lexical.map((r) => r.id))
  vector = vector.filter(
    (r) => r.similarity >= MIN_VECTOR_SIMILARITY || lexicalIds.has(r.id)
  )
  const acc = new Map<string, { hit: RagHit; score: number }>()
  vector.forEach((r, i) => {
    acc.set(r.id, {
      hit: hitOf(r, r.similarity),
      score: 1 / (K + i + 1),
    })
  })
  lexical.forEach((r, i) => {
    const s = 1 / (K + i + 1)
    const existing = acc.get(r.id)
    if (existing) existing.score += s
    else
      acc.set(r.id, {
        hit: hitOf(r, 0),
        score: s,
      })
  })
  return [...acc.values()]
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((x) => x.hit)
}

/**
 * Hybrid (vector + full-text) retrieval fused with RRF. `textConfig` is the
 * Postgres text-search configuration of the lexical leg (default: the stored
 * column's 'german'). Any other configuration builds the tsvector on the fly, so
 * only pass it together with a narrow `extraWhere` (one course): see
 * `src/lib/retrieval/text-config.ts` for the reason and the clean follow-up.
 */
export async function hybridSearch(
  userId: string,
  query: string,
  extraWhere: SQL[],
  limit: number,
  textConfig: TextSearchConfig = STORED_TSV_CONFIG
): Promise<RagHit[]> {
  const ai = await getSetting("ai")
  const embeddingRef = ai?.defaultEmbeddingModel
  if (!embeddingRef) return []
  // Over the monthly cap, degrade gracefully: skip the (paid) query embedding
  // and rerank and serve lexical-only results rather than hard-failing search.
  const overLimit = await isOverLimit(userId)
  const pool = Math.max(limit * 4, 24)
  const base = and(eq(material.userId, userId), ...extraWhere)

  // Lexical ranking via Postgres full-text search over the generated tsvector.
  // websearch_to_tsquery never throws on arbitrary (user/model-supplied) query
  // strings and supports quoted phrases. Config MUST match the generated
  // column's config (schema/material-chunks.ts) or stemming mismatches kill
  // recall despite the GIN index.
  const stored = textConfig === STORED_TSV_CONFIG
  // `textConfig` is a closed union of config names (never user input), so it is
  // safe to inline as an identifier-like literal.
  const cfg = sql.raw(`'${textConfig}'::regconfig`)
  const tsq = stored
    ? sql`websearch_to_tsquery('german', ${query})`
    : sql`websearch_to_tsquery(${cfg}, ${query})`
  const tsv = stored ? sql`${materialChunk.contentTsv}` : sql`to_tsvector(${cfg}, ${materialChunk.content})`
  const lexical = await db
    .select({
      id: materialChunk.id,
      content: materialChunk.content,
      materialName: material.name,
      materialId: material.id,
      level: materialChunk.level,
      locator: materialChunk.locator,
      headingPath: materialChunk.headingPath,
    })
    .from(materialChunk)
    .innerJoin(material, eq(materialChunk.materialId, material.id))
    .where(and(base, sql`${tsv} @@ ${tsq}`))
    .orderBy(sql`ts_rank(${tsv}, ${tsq}) DESC`)
    .limit(pool)

  // Vector (cosine) ranking — uses the HNSW ANN column when an admin has built
  // it for the active model, otherwise the dimensionless sequential scan.
  // Skipped entirely when over the monthly cap (see `overLimit`).
  let vector: ScoredRow[] = []
  if (!overLimit) {
    const annDim = await annDimensionFor(embeddingRef)
    const model = await getEmbeddingModel(embeddingRef, userId)
    const { embedding } = await runAi(
      {
        userId,
        model: embeddingRef,
        feature: "embedding-query",
        operation: "ai_embed",
        audit: false, // retrieval happens constantly — ledger only, no audit spam
      },
      () => embed({ model, value: query })
    )
    const vectorLiteral = `[${embedding.join(",")}]`
    const embCol = annDim
      ? sql.raw("material_chunk.embedding_hnsw")
      : sql`${materialChunk.embedding}`
    const distExpr = sql`${embCol} <=> ${vectorLiteral}::vector`
    const vectorWhere = annDim
      ? and(base, eq(materialChunk.embeddingModel, embeddingRef), sql`${embCol} IS NOT NULL`)
      : and(base, eq(materialChunk.embeddingModel, embeddingRef))
    vector = await db
      .select({
        id: materialChunk.id,
        content: materialChunk.content,
        materialName: material.name,
        materialId: material.id,
        level: materialChunk.level,
        locator: materialChunk.locator,
        headingPath: materialChunk.headingPath,
        similarity: sql<number>`1 - (${distExpr})`,
      })
      .from(materialChunk)
      .innerJoin(material, eq(materialChunk.materialId, material.id))
      .where(vectorWhere)
      .orderBy(distExpr)
      .limit(pool)
  }

  // Optional precision pass: let the chat model re-rank a wider candidate set.
  // Also skipped over the cap (the rerank call is a paid model invocation).
  if (ai?.rerank && !overLimit) {
    const candidates = rrfFuse(vector, lexical, Math.min(pool, limit * 3))
    if (candidates.length > limit) return rerankHits(userId, query, candidates, limit)
    return candidates
  }
  return rrfFuse(vector, lexical, limit)
}

/**
 * LLM re-ranking (admin opt-in): scores the fused candidates against the query
 * with the user's default model and keeps the top `limit`. Best-effort — any
 * failure falls back to the RRF order.
 */
async function rerankHits(
  userId: string,
  query: string,
  candidates: RagHit[],
  limit: number
): Promise<RagHit[]> {
  try {
    const modelRef = await resolveModelForUser(userId)
    if (!modelRef) return candidates.slice(0, limit)
    const model = await getLanguageModel(modelRef, userId)
    const { generateObject } = await import("ai")
    const { z } = await import("zod")
    const numbered = candidates
      .map((c, i) => `[${i}] ${c.content.slice(0, 500)}`)
      .join("\n---\n")
    const { object } = await runAi(
      {
        userId,
        model: modelRef,
        feature: "rerank",
        operation: "ai_embed",
        audit: false,
      },
      () =>
        generateObject({
          model,
          temperature: 0,
          maxOutputTokens: 200,
          schema: z.object({ ranking: z.array(z.number().int()).max(candidates.length) }),
          prompt: `Rank these excerpts by relevance to the query. Return the indices of the ${limit} most relevant, best first.\nQuery: ${query}\n\nExcerpts:\n${numbered}`,
        })
    )
    const seen = new Set<number>()
    const ranked: RagHit[] = []
    for (const i of object.ranking) {
      if (Number.isInteger(i) && i >= 0 && i < candidates.length && !seen.has(i)) {
        seen.add(i)
        ranked.push(candidates[i]!) // range-checked in the condition above
        if (ranked.length === limit) break
      }
    }
    // Fill up from the RRF order if the model returned too few valid indices.
    for (let i = 0; ranked.length < limit && i < candidates.length; i++) {
      if (!seen.has(i)) ranked.push(candidates[i]!) // i < candidates.length
    }
    return ranked
  } catch (error) {
    console.warn("[rag] rerank failed — falling back to RRF order", error)
    return candidates.slice(0, limit)
  }
}

/** Hybrid (vector + lexical, RRF-fused) search over the user's material chunks. */
export async function searchChunks(
  userId: string,
  query: string,
  options: { moduleId?: string | null; limit?: number } = {}
): Promise<RagHit[]> {
  const extra = options.moduleId ? [eq(material.moduleId, options.moduleId)] : []
  return hybridSearch(userId, query, extra, options.limit ?? 6)
}

/**
 * Hybrid search scoped to specific materials (topic grounding). Used by
 * coverage-driven generation to pull substantial, focused context for one topic
 * across exactly the materials that back it — far more than the global top-k the
 * interactive path uses. Searches leaf chunks (level 0) only.
 */
export async function searchChunksInMaterials(
  userId: string,
  query: string,
  materialIds: string[],
  options: { limit?: number } = {}
): Promise<RagHit[]> {
  if (materialIds.length === 0) return []
  return hybridSearch(
    userId,
    query,
    [inArray(materialChunk.materialId, materialIds), eq(materialChunk.level, 0)],
    options.limit ?? 16
  )
}

/**
 * Falls back to raw excerpts from the module's materials when semantic
 * search finds nothing usable (no embedding model configured, or the query
 * text — e.g. a generic deck/quiz name — doesn't match anything). Ensures
 * generation always has something concrete to ground on instead of
 * inventing unrelated content.
 */
export async function getModuleMaterialSample(
  userId: string,
  moduleId: string,
  options: { maxMaterials?: number; maxCharsPerMaterial?: number } = {}
): Promise<RagHit[]> {
  const rows = await db.query.material.findMany({
    where: and(eq(material.userId, userId), eq(material.moduleId, moduleId)),
    columns: { id: true, name: true, textContent: true },
    limit: options.maxMaterials ?? 4,
  })
  return rows
    .filter((r) => r.textContent)
    .map((r) => ({
      content: r.textContent!.slice(0, options.maxCharsPerMaterial ?? 1500),
      materialName: r.name,
      materialId: r.id,
      similarity: 0,
      chunkId: null,
      level: 0,
      locator: null,
      headingPath: null,
    }))
}
