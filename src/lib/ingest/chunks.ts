import "server-only"
import type { db } from "@/db"
import { materialChunk } from "@/db/schema"
import type { ChunkLocator } from "@/lib/model"
import type { Chunk } from "./types"

/** The database handle or a transaction of it. */
export type DbExecutor = Pick<typeof db, "insert" | "delete" | "select" | "update" | "execute">

export type ChunkRow = typeof materialChunk.$inferInsert

/** Leaf (level 0) rows for chunks and their vectors, in chunk order. */
export function toLeafRows(args: {
  materialId: string
  chunks: Chunk[]
  embeddings: number[][]
  embeddingRef: string
  contextHeader: string
}): ChunkRow[] {
  const { materialId, chunks, embeddings, embeddingRef, contextHeader } = args
  return chunks.map((chunk, i) => ({
    materialId,
    chunkIndex: chunk.chunkIndex,
    content: chunk.content,
    embedding: embeddings[i]!, // one vector per chunk, checked by the caller
    embeddingModel: embeddingRef,
    level: 0,
    contextualHeader: contextHeader || null,
    locator: chunk.locator,
    headingPath: chunk.headingPath,
  }))
}

/**
 * Inserts chunk rows, skipping any that collide with the unique identity
 * (material, embedding model, level, chunk index). Concurrent or retried runs
 * therefore converge instead of duplicating. Returns how many rows were new.
 */
export async function insertChunkRows(executor: DbExecutor, rows: ChunkRow[]): Promise<number> {
  if (rows.length === 0) return 0
  const inserted = await executor
    .insert(materialChunk)
    .values(rows)
    .onConflictDoNothing()
    .returning({ id: materialChunk.id })
  return inserted.length
}

function sameLocator(a: ChunkLocator | null | undefined, b: ChunkLocator | null): boolean {
  if (!a || !b) return !a && !b
  return a.kind === b.kind && a.start === b.start && a.end === b.end && a.label === b.label
}

function sameStrings(a: string[] | null | undefined, b: string[]): boolean {
  const left = a ?? []
  return left.length === b.length && left.every((s, i) => s === b[i])
}

/** Whether a stored leaf chunk already equals the chunk the chunker produced. */
export function chunkUnchanged(
  stored: { content: string; locator: ChunkLocator | null; headingPath: string[] | null },
  chunk: Chunk
): boolean {
  return (
    stored.content === chunk.content &&
    sameLocator(stored.locator, chunk.locator) &&
    sameStrings(stored.headingPath, chunk.headingPath)
  )
}
