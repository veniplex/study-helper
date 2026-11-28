"use server"

import { revalidatePath } from "next/cache"
import { requireSession } from "@/lib/auth/session"
import { adaptItemFor, elaborateItem, memoryAidForItem, type AdaptResult } from "@/lib/items/derive"
import { editItem, flagItem, removeItem, restoreItem, revalidateFlaggedItem, type ItemEdit, type ManageResult } from "@/lib/items/manage"
import {
  startCourseItemsJob,
  startTopicGeneration,
  type GenerateKind,
  type ItemsStartError,
} from "@/lib/items/orchestrate"
import {
  getItem,
  getItemCountsByTopic,
  getTopicItemCounts,
  getTopicItems,
  type ItemCounts,
  type ItemFilter,
  type ItemView,
} from "@/lib/items/queries"
import type { ElaborationPrompt, MemoryAid } from "@/lib/items/types"
import type { AdaptInstruction } from "@/lib/llm/functions/adapt-item"
import type { FlagReason } from "@/lib/model"
import { checkRateLimit } from "@/lib/rate-limit"
import { ownModule } from "@/lib/studies/access"

/**
 * Server actions of the item package (concept 8.2 `POST /topics/{id}/generate`,
 * `POST /flags`, principle 7). They return plain result objects instead of
 * throwing for expected failures, so the UI can show "no AI model configured",
 * "AI budget reached" or "not found" as a state. Everything runs as the signed-in
 * user; another user's ids read as `not_found`.
 */

export type GenerateActionResult =
  | { ok: true; jobId: string; /** A job for this topic was already running (or paused) and is used instead. */ joined: boolean; kinds: ("cards" | "questions")[]; unit?: { ok: true; jobId: string } | { ok: false; error: ItemsStartError } }
  | { ok: false; error: ItemsStartError }

const START_LIMIT = { max: 8, windowMs: 60_000 }
const AI_LIMIT = { max: 30, windowMs: 60_000 }

const tooMany = () => ({ ok: false as const, error: { kind: "rate_limited" as const, message: "Too many requests." } })

/**
 * `generateForTopic`: starts F06 (cards) and/or F07 (questions) for a topic as one
 * resumable AI job; `"unit"` in `kinds` is handed to the unit generator once that
 * package registers one and answered with `not_available` until then. Re-running
 * adds only what is missing; `regenerate` retires the unedited, unattempted
 * generated items of the requested kinds first and bypasses the cache.
 */
export async function generateForTopic(input: {
  topicId: string
  kinds: GenerateKind[]
  pattern?: string | null
  regenerate?: boolean
}): Promise<GenerateActionResult> {
  const session = await requireSession()
  if (!checkRateLimit(`items-start:${session.user.id}`, START_LIMIT.max, START_LIMIT.windowMs)) {
    return { ok: false, error: { kind: "invalid_request", reason: "rate_limited", message: "Too many requests." } }
  }
  const res = await startTopicGeneration({ userId: session.user.id, ...input })
  if (!res.ok) return res
  revalidatePath("/", "layout")
  return { ok: true, jobId: res.jobId, joined: res.joined, kinds: res.kinds, ...(res.unit ? { unit: res.unit } : {}) }
}

/** The same for every active topic of a course (one job, per-topic state in the job's params). */
export async function generateForCourse(
  moduleId: string,
  opts: { kinds?: ("cards" | "questions")[]; regenerate?: boolean } = {}
): Promise<GenerateActionResult> {
  const session = await requireSession()
  await ownModule(moduleId, session.user.id)
  if (!checkRateLimit(`items-start:${session.user.id}`, START_LIMIT.max, START_LIMIT.windowMs)) {
    return { ok: false, error: { kind: "invalid_request", reason: "rate_limited", message: "Too many requests." } }
  }
  const res = await startCourseItemsJob({ userId: session.user.id, moduleId, kinds: opts.kinds ?? ["cards", "questions"], regenerate: opts.regenerate })
  if (!res.ok) return res
  revalidatePath("/", "layout")
  return { ok: true, jobId: res.jobId, joined: res.joined, kinds: res.kinds }
}

// ---- Learner control -----------------------------------------------------------------------------------

/** Edits a card or question. The code checks run again; a failing edit is refused with the issues. Marks the item as edited. */
export async function updateItem(itemId: string, edit: ItemEdit): Promise<ManageResult<{ item: { id: string; payload: unknown } }>> {
  const session = await requireSession()
  const res = await editItem(session.user.id, itemId, edit)
  if (res.ok) revalidatePath("/", "layout")
  return res
}

/** Flags an item: it leaves the session queue at once and is queued for re-validation. */
export async function flagItemAction(itemId: string, reason: FlagReason, note?: string): Promise<ManageResult<{ flagId: string }>> {
  const session = await requireSession()
  const res = await flagItem(session.user.id, itemId, reason, note)
  if (res.ok) revalidatePath("/", "layout")
  return res
}

export async function restoreItemAction(itemId: string): Promise<ManageResult> {
  const session = await requireSession()
  const res = await restoreItem(session.user.id, itemId)
  if (res.ok) revalidatePath("/", "layout")
  return res
}

/** Re-validation of a flagged item (9.2): retired when it fails, kept flagged when it still passes. */
export async function revalidateFlaggedItemAction(itemId: string): Promise<ManageResult<{ passed: boolean; status: string }>> {
  const session = await requireSession()
  if (!checkRateLimit(`items-ai:${session.user.id}`, AI_LIMIT.max, AI_LIMIT.windowMs)) return tooMany()
  const res = await revalidateFlaggedItem(session.user.id, itemId, { userId: session.user.id })
  if (res.ok) revalidatePath("/", "layout")
  return res
}

/** Delete or retire an item (retired when the learner has attempts on it; `hard` deletes anyway). */
export async function removeItemAction(itemId: string, opts: { hard?: boolean } = {}): Promise<ManageResult<{ removed: "deleted" | "retired" }>> {
  const session = await requireSession()
  const res = await removeItem(session.user.id, itemId, opts)
  if (res.ok) revalidatePath("/", "layout")
  return res
}

// ---- F10, F11, F12 ---------------------------------------------------------------------------------------

/** F10: one or two elaboration prompts for an item (cached on the item). */
export async function elaborateItemAction(
  itemId: string,
  opts: { regenerate?: boolean } = {}
): Promise<ManageResult<{ prompts: ElaborationPrompt[]; cached: boolean }>> {
  const session = await requireSession()
  if (!checkRateLimit(`items-ai:${session.user.id}`, AI_LIMIT.max, AI_LIMIT.windowMs)) return tooMany()
  const res = await elaborateItem(session.user.id, itemId, { userId: session.user.id }, opts)
  return res.ok ? { ok: true, prompts: res.prompts, cached: res.cached } : res
}

/** F11: a memory aid on request, stored on the item as an ungrounded aid (the UI decides the label). */
export async function memoryAidAction(
  itemId: string,
  opts: { kind?: "mnemonic" | "analogy" | "example" } = {}
): Promise<ManageResult<{ aid: MemoryAid }>> {
  const session = await requireSession()
  if (!checkRateLimit(`items-ai:${session.user.id}`, AI_LIMIT.max, AI_LIMIT.windowMs)) return tooMany()
  const res = await memoryAidForItem(session.user.id, itemId, { userId: session.user.id }, opts)
  return res.ok ? { ok: true, aid: res.aid } : res
}

/** F12: a simpler, harder, translated or new variant as a NEW item linked to the original. */
export async function adaptItemAction(
  itemId: string,
  req: { instruction: AdaptInstruction; targetLanguage?: string }
): Promise<Omit<Extract<AdaptResult, { ok: true }>, "usage"> | Extract<AdaptResult, { ok: false }>> {
  const session = await requireSession()
  if (!checkRateLimit(`items-ai:${session.user.id}`, AI_LIMIT.max, AI_LIMIT.windowMs)) return tooMany()
  const res = await adaptItemFor(session.user.id, itemId, req, { userId: session.user.id })
  if (!res.ok) return res
  revalidatePath("/", "layout")
  return { ok: true, itemId: res.itemId, status: res.status, ...(res.reason ? { reason: res.reason } : {}) }
}

// ---- Read API --------------------------------------------------------------------------------------------

/** Items of a topic; playable only unless `include` names more statuses (drafts carry the reason they failed). */
export async function loadTopicItems(topicId: string, filter: ItemFilter = {}): Promise<ItemView[]> {
  const session = await requireSession()
  return getTopicItems(session.user.id, topicId, filter)
}

export async function loadItem(itemId: string): Promise<ItemView | null> {
  const session = await requireSession()
  return getItem(session.user.id, itemId)
}

/** Counts per topic by kind, level and status, for the topic map. */
export async function loadItemCounts(moduleId: string): Promise<Record<string, ItemCounts>> {
  const session = await requireSession()
  await ownModule(moduleId, session.user.id)
  return getItemCountsByTopic(session.user.id, moduleId)
}

export async function loadTopicItemCounts(topicId: string): Promise<ItemCounts> {
  const session = await requireSession()
  return getTopicItemCounts(session.user.id, topicId)
}
