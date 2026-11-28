import "server-only"
import { and, eq, isNull } from "drizzle-orm"
import { db } from "@/db"
import { feedbackFlag, item, studyModule } from "@/db/schema"
import type { FunctionContext } from "@/lib/knowledge/types"
import { gatewayEmbedder } from "@/lib/knowledge/elements"
import { gatewayBlindSolver } from "@/lib/checks/blind-solve"
import { gatewayGroundingChecker, skipGroundingChecker } from "@/lib/llm/functions/check-grounding"
import { inSmallModelMode } from "@/lib/llm/tiers"
import type { GatewayError } from "@/lib/llm/types"
import { FLAG_REASONS, type ContentStatus, type FlagReason, type Notation } from "@/lib/model"
import { ITEM_BLOCK_TYPES } from "./forms"
import { passedRecord, runCodeStages, type ItemCandidate } from "./pipeline"
import { attemptedItemIds, deleteItems, itemsByIds, retireItems, type StoredItem } from "./store"
import { questionBlockOf } from "./text"
import type { GeneratedCardPayload, ItemMeta, ItemValidationRecord } from "./types"
import { validateDrafts, type ValidateDeps } from "./validate"

/**
 * Learner control over items (principle 7): edit, flag, retire, delete. Plain
 * result objects, no throwing for expected failures; every function is scoped to
 * the user (a foreign item id reads as `not_found`).
 */

export type ManageError = {
  kind: "not_found" | "invalid" | "conflict" | "budget_exceeded" | "unavailable" | "rate_limited" | "invalid_output" | "refused"
  message: string
  reason?: string
  issues?: string[]
}
export type ManageResult<T extends object = object> = ({ ok: true } & T) | { ok: false; error: ManageError }

const notFound = (): { ok: false; error: ManageError } => ({ ok: false, error: { kind: "not_found", message: "Item not found." } })
export const fromGateway = (e: GatewayError): { ok: false; error: ManageError } => ({
  ok: false,
  error: { kind: e.kind, message: e.message, ...(e.reason ? { reason: e.reason } : {}) },
})

async function ownItem(userId: string, itemId: string): Promise<StoredItem | null> {
  return (await itemsByIds(userId, [itemId]))[0] ?? null
}

const metaOf = (s: StoredItem): ItemMeta => ((s.payload as { meta?: ItemMeta } | null)?.meta ?? {}) as ItemMeta

async function notationsOf(moduleId: string | null): Promise<readonly Notation[]> {
  if (!moduleId) return []
  const mod = await db.query.studyModule.findFirst({ where: eq(studyModule.id, moduleId), columns: { profile: true } })
  return mod?.profile?.notations ?? []
}

// ---- Edit -----------------------------------------------------------------------------------------

export type ItemEdit =
  | { front?: string; back?: string; cardType?: GeneratedCardPayload["cardType"] }
  | { block?: unknown; explanation?: string }

/**
 * The learner changes an item. The code stages (schema, answer keys or card rules)
 * run again on the result; a failing edit is refused with the issues and changes
 * nothing. A saved edit marks the item `origin: manual` and `meta.edited`, so
 * regeneration never overwrites or retires it, and clears its embedding (the old
 * one describes the old text). The status is unchanged.
 */
export async function editItem(userId: string, itemId: string, edit: ItemEdit): Promise<ManageResult<{ item: { id: string; payload: unknown } }>> {
  const s = await ownItem(userId, itemId)
  if (!s || s.status === "retired") return notFound()
  const old = (s.payload ?? {}) as Record<string, unknown>
  const notations = await notationsOf(s.moduleId)
  const meta: ItemMeta = { ...metaOf(s), edited: true }
  let candidate: ItemCandidate
  if (s.kind === "card") {
    const e = edit as { front?: string; back?: string; cardType?: string }
    candidate = {
      key: s.id,
      kind: "card",
      elementIds: s.elementIds,
      level: s.level,
      payload: { front: e.front ?? old.front, back: e.back ?? old.back, cardType: e.cardType ?? old.cardType ?? "fact" },
      sourceChunkIds: [],
      meta,
    }
  } else {
    const e = edit as { block?: unknown; explanation?: string }
    const oldBlock = (questionBlockOf(s.payload) ?? {}) as unknown as Record<string, unknown>
    const next: Record<string, unknown> = { ...((e.block as Record<string, unknown> | undefined) ?? oldBlock) }
    // What code owns stays: id, element, level, sources and the scored flag.
    for (const k of ["id", "knowledge_element_id", "level", "sources", "scored"]) if (oldBlock[k] !== undefined) next[k] = oldBlock[k]
    candidate = {
      key: s.id,
      kind: "question",
      elementIds: s.elementIds,
      level: s.level,
      payload: next,
      explanation: e.explanation ?? (typeof old.explanation === "string" ? old.explanation : undefined),
      sourceChunkIds: [],
      meta,
      allowedForms: [...ITEM_BLOCK_TYPES],
    }
  }
  const code = runCodeStages(candidate, { notations })
  if (!code.ok) return { ok: false, error: { kind: "invalid", message: "The edited item does not pass the checks.", issues: code.failure.issues } }
  const record = passedRecord({
    checks: code.checks,
    repairs: 0,
    unverified: s.validation?.unverified,
    generatedBy: s.validation?.generatedBy,
    extra: { editedAt: new Date().toISOString() },
  })
  await db
    .update(item)
    .set({
      payload: code.payload as never,
      origin: s.origin === "generated" ? "manual" : s.origin,
      // An edit of a still-draft item keeps it a draft; everything else keeps its status and stays validated.
      validation: s.status === "draft" ? s.validation : record,
      embedding: null,
      embeddingModel: null,
    })
    .where(and(eq(item.id, itemId), eq(item.userId, userId)))
  return { ok: true, item: { id: itemId, payload: code.payload } }
}

// ---- Flag, restore, retire, delete ----------------------------------------------------------------------

/**
 * Flags an item (`POST /flags`, principle 7). The item leaves the session queue at
 * once (status `flagged`) and is queued for re-validation (9.2): the flag row
 * stays unresolved until `revalidateFlaggedItem` or `restoreItem` settles it.
 */
export async function flagItem(userId: string, itemId: string, reason: FlagReason, note?: string): Promise<ManageResult<{ flagId: string }>> {
  if (!(FLAG_REASONS as readonly string[]).includes(reason)) return { ok: false, error: { kind: "invalid", message: "Unknown reason." } }
  const s = await ownItem(userId, itemId)
  if (!s || s.status === "retired") return notFound()
  const existing = await db.query.feedbackFlag.findFirst({
    where: and(eq(feedbackFlag.userId, userId), eq(feedbackFlag.ownerType, "item"), eq(feedbackFlag.ownerId, itemId), eq(feedbackFlag.reason, reason), isNull(feedbackFlag.resolvedAt)),
    columns: { id: true },
  })
  const flagId =
    existing?.id ??
    (
      await db
        .insert(feedbackFlag)
        .values({ userId, moduleId: s.moduleId, ownerType: "item", ownerId: itemId, reason, note: note?.slice(0, 1000) ?? null, promptVersion: s.promptVersion })
        .returning({ id: feedbackFlag.id })
    )[0]!.id
  if (s.status !== "flagged") await db.update(item).set({ status: "flagged" }).where(and(eq(item.id, itemId), eq(item.userId, userId)))
  return { ok: true, flagId }
}

/** Puts a flagged item back in the queue (the learner disagrees with their own flag, or fixed the item). Needs a passed validation for generated items. */
export async function restoreItem(userId: string, itemId: string): Promise<ManageResult> {
  const s = await ownItem(userId, itemId)
  if (!s || s.status !== "flagged") return notFound()
  if ((s.origin === "generated" || s.origin === "original_exam") && s.validation?.passed !== true) {
    return { ok: false, error: { kind: "conflict", message: "The item did not pass validation and cannot be restored." } }
  }
  await db.update(item).set({ status: "ready" }).where(and(eq(item.id, itemId), eq(item.userId, userId)))
  await db
    .update(feedbackFlag)
    .set({ resolvedAt: new Date() })
    .where(and(eq(feedbackFlag.userId, userId), eq(feedbackFlag.ownerType, "item"), eq(feedbackFlag.ownerId, itemId), isNull(feedbackFlag.resolvedAt)))
  return { ok: true }
}

export type RevalidateDeps = Partial<ValidateDeps> & { smallModelMode?: () => Promise<boolean> }

/**
 * Re-validation of a flagged item (9.2): grounding and blind solve run again on
 * it. If it fails, it is retired and its flags resolved; if it still passes it
 * stays flagged (the learner reported something the checks cannot see) with the
 * fresh record, and `restoreItem` can put it back.
 */
export async function revalidateFlaggedItem(userId: string, itemId: string, ctx: FunctionContext, deps: RevalidateDeps = {}): Promise<ManageResult<{ passed: boolean; status: ContentStatus }>> {
  const s = await ownItem(userId, itemId)
  if (!s || s.status !== "flagged" || !s.moduleId) return notFound()
  const fctx: FunctionContext = { ...ctx, userId, moduleId: s.moduleId }
  const small = await (deps.smallModelMode ?? inSmallModelMode)()
  const res = await validateDrafts({
    userId,
    moduleId: s.moduleId,
    itemIds: [itemId],
    recheck: true,
    ctx: fctx,
    deps: {
      checker: deps.checker ?? (small ? skipGroundingChecker : gatewayGroundingChecker),
      solver: deps.solver ?? gatewayBlindSolver({ functionId: "F07" }),
      embed: deps.embed === undefined ? gatewayEmbedder(fctx) : deps.embed,
      now: deps.now,
    },
  })
  if (!res.ok) return fromGateway(res.error)
  const passed = res.report.promoted.includes(itemId)
  const after = await ownItem(userId, itemId)
  const record = after?.validation
  if (record) {
    await db
      .update(item)
      .set({ validation: withRevalidation(record, passed) })
      .where(and(eq(item.id, itemId), eq(item.userId, userId)))
  }
  if (!passed) {
    await retireItems(userId, [itemId])
    await db
      .update(feedbackFlag)
      .set({ resolvedAt: new Date() })
      .where(and(eq(feedbackFlag.userId, userId), eq(feedbackFlag.ownerType, "item"), eq(feedbackFlag.ownerId, itemId), isNull(feedbackFlag.resolvedAt)))
  }
  return { ok: true, passed, status: passed ? "flagged" : "retired" }
}

/**
 * Removes an item from practice. An item the learner has attempted is retired
 * (attempts and memory state keep their subject, concept 8.1); one without attempts
 * is deleted for good together with its source refs. `hard: true` deletes either way.
 */
export async function removeItem(userId: string, itemId: string, opts: { hard?: boolean } = {}): Promise<ManageResult<{ removed: "deleted" | "retired" }>> {
  const s = await ownItem(userId, itemId)
  if (!s) return notFound()
  const attempted = opts.hard ? new Set<string>() : await attemptedItemIds(userId, [itemId])
  if (attempted.has(itemId)) {
    await retireItems(userId, [itemId])
    return { ok: true, removed: "retired" }
  }
  await deleteItems(userId, [itemId])
  return { ok: true, removed: "deleted" }
}


function withRevalidation(record: ItemValidationRecord, passed: boolean): ItemValidationRecord {
  return { ...record, revalidation: { at: new Date().toISOString(), passed, ...(passed ? {} : { reason: record.reason }) } }
}
