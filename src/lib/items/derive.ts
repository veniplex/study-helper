import "server-only"
import { and, asc, eq, inArray, ne } from "drizzle-orm"
import { db } from "@/db"
import { item, knowledgeElement, sourceRef, studyModule } from "@/db/schema"
import { gatewayBlindSolver } from "@/lib/checks/blind-solve"
import { gatewayEmbedder } from "@/lib/knowledge/elements"
import type { FunctionContext, PromptChunk } from "@/lib/knowledge/types"
import { adaptItem, type AdaptInstruction } from "@/lib/llm/functions/adapt-item"
import { gatewayGroundingChecker, skipGroundingChecker } from "@/lib/llm/functions/check-grounding"
import { elaborationPrompts } from "@/lib/llm/functions/elaboration-prompts"
import { memoryAid, type MemoryAidInput } from "@/lib/llm/functions/memory-aid"
import { inSmallModelMode } from "@/lib/llm/tiers"
import { addUsage, EMPTY_USAGE, type LlmUsage } from "@/lib/llm/types"
import type { Notation } from "@/lib/model"
import { fromGateway, type ManageResult } from "./manage"
import { allowedForms } from "./forms"
import { failedRecord, screenCandidates, type ItemCandidate } from "./pipeline"
import { insertDraftItems, itemsByIds, loadChunksByIds, sourcesOfItems, type StoredItem } from "./store"
import type { ElaborationPrompt, ItemMeta, MemoryAid } from "./types"
import { pendingRecord, validateDrafts, type ValidateDeps } from "./validate"

/**
 * F10 (elaboration prompts), F11 (memory aid) and F12 (adapt item): the per-item
 * AI functions. They work on ONE item of the user's, through its first knowledge
 * element. F10 and F11 store their output on the item (`payload.meta`), never as
 * an item; F11's is marked `ungrounded` for good. F12 creates a new item linked to
 * the original and sends it through the same validation pipeline as generation.
 */

type ElementRow = typeof knowledgeElement.$inferSelect

async function elementOf(userId: string, s: StoredItem): Promise<ElementRow | null> {
  if (s.elementIds.length === 0) return null
  const rows = await db
    .select()
    .from(knowledgeElement)
    .where(and(inArray(knowledgeElement.id, s.elementIds), eq(knowledgeElement.userId, userId)))
    .orderBy(asc(knowledgeElement.createdAt))
  // Keep the link order (the first element is the primary one).
  return s.elementIds.map((id) => rows.find((r) => r.id === id)).find(Boolean) ?? null
}

async function languageOf(moduleId: string | null): Promise<string | undefined> {
  if (!moduleId) return undefined
  const mod = await db.query.studyModule.findFirst({ where: eq(studyModule.id, moduleId), columns: { language: true } })
  return mod?.language ?? undefined
}

async function saveMeta(userId: string, s: StoredItem, patch: Partial<ItemMeta>): Promise<void> {
  const payload = { ...((s.payload ?? {}) as Record<string, unknown>) }
  payload.meta = { ...((payload.meta as ItemMeta | undefined) ?? {}), ...patch }
  await db.update(item).set({ payload: payload as never }).where(and(eq(item.id, s.id), eq(item.userId, userId)))
}

const MAX_AIDS = 5

// ---- F10 -------------------------------------------------------------------------------------------

/**
 * One or two "why" / "how does this relate" follow-ups for an item. The result is
 * cached on the item (`meta.elaborations`); `regenerate` asks again.
 */
export async function elaborateItem(
  userId: string,
  itemId: string,
  ctx: FunctionContext,
  opts: { regenerate?: boolean } = {}
): Promise<ManageResult<{ prompts: ElaborationPrompt[]; cached: boolean; usage: LlmUsage }>> {
  const [s] = await itemsByIds(userId, [itemId])
  if (!s || s.status === "retired") return { ok: false, error: { kind: "not_found", message: "Item not found." } }
  const cached = ((s.payload as { meta?: ItemMeta } | null)?.meta ?? {}).elaborations
  if (cached && !opts.regenerate) return { ok: true, prompts: cached.prompts, cached: true, usage: EMPTY_USAGE }
  const el = await elementOf(userId, s)
  if (!el) return { ok: false, error: { kind: "invalid", message: "The item is not linked to a knowledge element." } }
  const related = el.topicId
    ? (
        await db
          .select({ title: knowledgeElement.title, statement: knowledgeElement.statement })
          .from(knowledgeElement)
          .where(and(eq(knowledgeElement.topicId, el.topicId), eq(knowledgeElement.userId, userId), eq(knowledgeElement.status, "ready"), ne(knowledgeElement.id, el.id)))
          .orderBy(asc(knowledgeElement.title))
          .limit(12)
      )
    : []
  const language = await languageOf(s.moduleId)
  const out = await elaborationPrompts(
    { item: { kind: s.kind, payload: s.payload }, element: { type: el.type, title: el.title, statement: el.statement }, related, bypassCache: opts.regenerate },
    { ...ctx, userId, moduleId: s.moduleId, language }
  )
  if (!out.ok) return fromGateway(out.error)
  const prompts = out.envelope.result.prompts
  await saveMeta(userId, s, { elaborations: { prompts, promptVersion: `F10@${out.envelope.prompt_version}`, createdAt: new Date().toISOString() } })
  return { ok: true, prompts, cached: false, usage: out.usage }
}

// ---- F11 -------------------------------------------------------------------------------------------

/**
 * A memory aid on request. Stored on the item (`meta.aids`, newest last, at most
 * five) and marked `ungrounded`; it is never an item, never gets sources and never
 * enters scheduling. The UI chooses the label text.
 */
export async function memoryAidForItem(
  userId: string,
  itemId: string,
  ctx: FunctionContext,
  opts: { kind?: MemoryAidInput["requestedKind"] } = {}
): Promise<ManageResult<{ aid: MemoryAid; usage: LlmUsage }>> {
  const [s] = await itemsByIds(userId, [itemId])
  if (!s || s.status === "retired") return { ok: false, error: { kind: "not_found", message: "Item not found." } }
  const el = await elementOf(userId, s)
  if (!el) return { ok: false, error: { kind: "invalid", message: "The item is not linked to a knowledge element." } }
  const language = await languageOf(s.moduleId)
  const out = await memoryAid(
    { item: { kind: s.kind, payload: s.payload }, element: { type: el.type, title: el.title, statement: el.statement }, requestedKind: opts.kind },
    { ...ctx, userId, moduleId: s.moduleId, language }
  )
  if (!out.ok) return fromGateway(out.error)
  const aid = out.envelope.result.aid
  const existing = (((s.payload as { meta?: ItemMeta } | null)?.meta ?? {}).aids ?? []) as MemoryAid[]
  await saveMeta(userId, s, { aids: [...existing, aid].slice(-MAX_AIDS) })
  return { ok: true, aid, usage: out.usage }
}

// ---- F12 -------------------------------------------------------------------------------------------

export type AdaptResult =
  | { ok: true; itemId: string; status: "ready" | "draft"; reason?: string; usage: LlmUsage }
  | { ok: false; error: import("./manage").ManageError }

export type AdaptDeps = Partial<ValidateDeps> & { smallModelMode?: () => Promise<boolean> }

/** The chunks an item stands on: its own source refs, else those of its element. Gone chunks are skipped. */
async function chunksOfItem(userId: string, s: StoredItem, el: ElementRow): Promise<PromptChunk[]> {
  const own = (await sourcesOfItems(userId, [s.id])).get(s.id) ?? []
  let ids = own.map((r) => r.chunkId).filter((c): c is string => Boolean(c))
  if (ids.length === 0) {
    const refs = await db
      .select({ chunkId: sourceRef.chunkId })
      .from(sourceRef)
      .where(and(eq(sourceRef.ownerType, "knowledge_element"), eq(sourceRef.ownerId, el.id)))
      .orderBy(asc(sourceRef.createdAt))
    ids = refs.map((r) => r.chunkId).filter((c): c is string => Boolean(c))
  }
  const loaded = await loadChunksByIds(userId, el.moduleId ?? s.moduleId, [...new Set(ids)])
  const order = new Map([...new Set(ids)].map((id, i) => [id, i]))
  return loaded.sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0)).slice(0, 4)
}

/**
 * F12: a simpler, harder, translated or new-variant version of an item, as a NEW
 * item linked to the original (`parent_item_id` and `meta.variantOf`) and to the
 * same elements. It starts as a draft, goes through the same pipeline (code
 * stages with one repair round, grounding, blind solve, duplicates) and is
 * `ready` only when everything passes; otherwise the draft stays with its reason.
 * The original is never changed.
 */
export async function adaptItemFor(
  userId: string,
  itemId: string,
  req: { instruction: AdaptInstruction; targetLanguage?: string },
  ctx: FunctionContext,
  deps: AdaptDeps = {}
): Promise<AdaptResult> {
  const [s] = await itemsByIds(userId, [itemId])
  if (!s || s.status === "retired" || !s.moduleId) return { ok: false, error: { kind: "not_found", message: "Item not found." } }
  if (req.instruction === "other_language" && !req.targetLanguage?.trim()) {
    return { ok: false, error: { kind: "invalid", message: "Name the target language." } }
  }
  const el = await elementOf(userId, s)
  if (!el) return { ok: false, error: { kind: "invalid", message: "The item is not linked to a knowledge element." } }
  const chunks = await chunksOfItem(userId, s, el)
  if (chunks.length === 0) {
    return { ok: false, error: { kind: "invalid", reason: "no_sources", message: "The item has no source chunks; a grounded variant cannot be made." } }
  }
  const mod = await db.query.studyModule.findFirst({ where: eq(studyModule.id, s.moduleId), columns: { profile: true, language: true } })
  const notations: readonly Notation[] = mod?.profile?.notations ?? []
  const fctx: FunctionContext = { ...ctx, userId, moduleId: s.moduleId, language: req.instruction === "other_language" ? req.targetLanguage : (mod?.language ?? undefined) }
  const originalBlock = (s.payload as { block?: { type?: string } } | null)?.block
  const forms =
    s.kind === "question"
      ? req.instruction === "other_language" && originalBlock?.type
        ? [originalBlock.type as never]
        : allowedForms(el.type, s.level, { notations })
      : []
  const out = await adaptItem({ instruction: req.instruction, targetLanguage: req.targetLanguage, item: { kind: s.kind, payload: s.payload, level: s.level }, element: { id: el.id, type: el.type, title: el.title, statement: el.statement }, chunks, forms, profile: mod?.profile ?? null }, fctx)
  if (!out.ok) return fromGateway(out.error)
  let usage = addUsage(EMPTY_USAGE, out.usage)

  const meta: ItemMeta = { variantOf: s.id, adaptation: req.instruction, language: req.instruction === "other_language" ? req.targetLanguage : (mod?.language ?? undefined) }
  const toCandidate = (c: typeof out.run.candidate): ItemCandidate => ({
    key: "variant",
    kind: c.kind,
    elementIds: s.elementIds,
    level: c.level,
    payload: c.payload,
    explanation: c.explanation,
    sourceChunkIds: c.sourceChunkIds,
    citedFallback: c.citedFallback,
    meta,
    allowedForms: forms.length > 0 ? forms : undefined,
  })
  const screened = await screenCandidates([toCandidate(out.run.candidate)], {
    notations,
    repair: async (failures) => {
      const res = await out.run.repair(failures.flatMap((f) => f.failure.issues))
      if (!res.ok) return res
      return { ok: true, candidates: [toCandidate(res.candidate)], usage: res.usage }
    },
  })
  usage = addUsage(usage, screened.usage)
  if (screened.error) return fromGateway(screened.error)
  const version = `F12@${out.envelope.prompt_version}`
  const chunkById = new Map(chunks.map((c) => [c.id, c]))
  const toSources = (ids: string[]) => ids.map((id) => chunkById.get(id)).filter((c): c is PromptChunk => Boolean(c)).map((chunk) => ({ chunk }))
  const pass = screened.passed[0]
  const fail = screened.failed[0]
  const [newId] = await insertDraftItems([
    pass
      ? { userId, moduleId: s.moduleId, kind: pass.candidate.kind, level: pass.candidate.level, payload: pass.payload, validation: pendingRecord({ checks: pass.checks, repairs: pass.repaired ? 1 : 0, generatedBy: version }), promptVersion: version, elementIds: s.elementIds, parentItemId: s.id, sources: toSources(pass.candidate.sourceChunkIds) }
      : { userId, moduleId: s.moduleId, kind: fail!.candidate.kind, level: fail!.candidate.level, payload: fail!.candidate.kind === "card" ? { ...(fail!.candidate.payload as object), meta } : { block: fail!.candidate.payload, explanation: fail!.candidate.explanation, meta }, validation: failedRecord({ stage: fail!.failure.stage, reason: fail!.failure.issues.join("; "), checks: fail!.checks, repairs: fail!.repaired ? 1 : 0, generatedBy: version }), promptVersion: version, elementIds: s.elementIds, parentItemId: s.id, sources: toSources(fail!.candidate.sourceChunkIds) },
  ])
  if (!pass) return { ok: true, itemId: newId!, status: "draft", reason: fail!.failure.issues.join("; "), usage }

  const small = await (deps.smallModelMode ?? inSmallModelMode)()
  const res = await validateDrafts({
    userId,
    moduleId: s.moduleId,
    itemIds: [newId!],
    ctx: fctx,
    deps: {
      checker: deps.checker ?? (small ? skipGroundingChecker : gatewayGroundingChecker),
      solver: deps.solver ?? gatewayBlindSolver({ functionId: "F12" }),
      embed: deps.embed === undefined ? gatewayEmbedder(fctx) : deps.embed,
      now: deps.now,
    },
  })
  usage = addUsage(usage, res.report.usage)
  if (!res.ok) return fromGateway(res.error)
  if (res.report.duplicatesDropped.length > 0) {
    return { ok: false, error: { kind: "conflict", reason: "duplicate", message: "The variant is too similar to an existing item and was dropped." } }
  }
  if (res.report.promoted.includes(newId!)) return { ok: true, itemId: newId!, status: "ready", usage }
  const failed = res.report.failed.find((f) => f.id === newId)
  return { ok: true, itemId: newId!, status: "draft", reason: failed ? `${failed.stage}: ${failed.reason}` : "validation did not pass", usage }
}
