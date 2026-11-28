import { and, eq, inArray } from "drizzle-orm"
import type { db as appDb } from "./index"
import { sourceRef } from "./schema"
import type { SourceOwnerType } from "@/lib/model"

/** The app db or a transaction handle. */
type Executor = Pick<typeof appDb, "delete">

/**
 * `source_ref` has a polymorphic owner, so the database cannot cascade when a
 * single owner row is hard-deleted. Call this in the same transaction as the
 * owner's delete. Attempts and feedback flags are intentionally not removed:
 * they are history / evaluation data and go with the module or user.
 */
export async function deleteSourceRefs(
  executor: Executor,
  ownerType: SourceOwnerType,
  ownerIds: string[]
): Promise<void> {
  if (ownerIds.length === 0) return
  await executor
    .delete(sourceRef)
    .where(and(eq(sourceRef.ownerType, ownerType), inArray(sourceRef.ownerId, ownerIds)))
}
