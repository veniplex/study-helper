/**
 * memory_state access (DB side of 7.4). Every write path locks the affected
 * rows with SELECT … FOR UPDATE inside the caller's transaction, always in
 * the same order (flashcard first when a migrated 1.x card is involved, then
 * memory_state rows by knowledge_element_id), so concurrent submissions —
 * two tabs, an offline replay racing a live review, the migration job —
 * serialize instead of losing an update or deadlocking.
 */
import { and, eq, inArray, isNull, sql } from "drizzle-orm"
import { memoryState } from "@/db/schema"
import type { Tx } from "./db"
import { pickMemory, type MemoryFields } from "./scheduling"

export type LockedMemory = MemoryFields & {
  id: string
  knowledgeElementId: string
  lastRating: number | null
  introducedAt: Date | null
}

/**
 * Creates missing states (FSRS New, due = `createDue`) and locks all states of
 * `elementIds` for this user. Returns them keyed by element id.
 */
export async function lockMemoryStates(
  tx: Tx,
  userId: string,
  elementIds: readonly string[],
  createDue: Date
): Promise<Map<string, LockedMemory>> {
  const ids = [...new Set(elementIds)].sort()
  const out = new Map<string, LockedMemory>()
  if (ids.length === 0) return out
  await tx
    .insert(memoryState)
    .values(ids.map((knowledgeElementId) => ({ userId, knowledgeElementId, due: createDue })))
    .onConflictDoNothing({ target: [memoryState.userId, memoryState.knowledgeElementId] })
  const rows = await tx
    .select()
    .from(memoryState)
    .where(and(eq(memoryState.userId, userId), inArray(memoryState.knowledgeElementId, ids)))
    .orderBy(memoryState.knowledgeElementId)
    .for("update")
  for (const r of rows) {
    out.set(r.knowledgeElementId, {
      ...pickMemory(r),
      id: r.id,
      knowledgeElementId: r.knowledgeElementId,
      lastRating: r.lastRating,
      introducedAt: r.introducedAt,
    })
  }
  return out
}

export async function writeMemoryState(
  tx: Tx,
  id: string,
  fields: MemoryFields,
  lastRating: number
): Promise<void> {
  await tx
    .update(memoryState)
    .set({ ...pickMemory(fields), lastRating })
    .where(eq(memoryState.id, id))
}

/**
 * "A finished unit marks its elements as introduced" (7.4): sets
 * `introduced_at` once (the first finish wins), creating the state if needed.
 * Does not touch the schedule.
 */
export async function markIntroduced(
  tx: Tx,
  userId: string,
  elementIds: readonly string[],
  at: Date
): Promise<number> {
  const ids = [...new Set(elementIds)].sort()
  if (ids.length === 0) return 0
  await lockMemoryStates(tx, userId, ids, at)
  const updated = await tx
    .update(memoryState)
    .set({ introducedAt: at })
    .where(
      and(
        eq(memoryState.userId, userId),
        inArray(memoryState.knowledgeElementId, ids),
        isNull(memoryState.introducedAt)
      )
    )
    .returning({ id: memoryState.id })
  return updated.length
}

/** Whether an element counts as introduced: explicitly, or reviewed at least once. */
export const introducedSql = sql`(${memoryState.introducedAt} IS NOT NULL OR ${memoryState.reps} > 0)`
