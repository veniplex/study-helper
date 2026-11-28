import "server-only"
import { and, eq, inArray } from "drizzle-orm"
import { db } from "@/db"
import { item, knowledgeElement, studyModule } from "@/db/schema"
import { isBlindFailure, type BlindSolveItem, type BlindSolver, type BlindVerdict } from "@/lib/checks/blind-solve"
import type { GroundingChecker, GroundingVerdict } from "@/lib/llm/functions/check-grounding"
import type { FunctionContext } from "@/lib/knowledge/types"
import { cosine } from "@/lib/knowledge/text"
import type { EmbedTextsFn } from "@/lib/knowledge/elements"
import type { GatewayError } from "@/lib/llm/types"
import { addUsage, EMPTY_USAGE, type LlmUsage } from "@/lib/llm/types"
import { isClosedBlock, isScored } from "@/lib/luf"
import type { Notation } from "@/lib/model"
import { failedRecord, passedRecord, runCodeStages, type ItemCandidate } from "./pipeline"
import { deleteItems, itemsByIds, itemsOfElements, loadChunksByIds, sourcesOfItems, type StoredItem } from "./store"
import { embedText, groundingStatement, itemKey, questionBlockOf } from "./text"
import { STAGE_CHECK, type ItemValidationRecord } from "./types"

/**
 * Stages 4 to 6 of the validation pipeline, run on draft items that already
 * passed the code stages (`pipeline.ts`):
 *
 *   4. grounding    the statements the item asserts against its cited chunks
 *                   (tier S; skipped -> the item carries an `unverified` marker)
 *   5. blind solve  a second model answers every scored closed block seeing only
 *                   what the learner sees plus the chunks; mismatch or ambiguity
 *                   fails (mandatory, also in small-model mode)
 *   6. duplicates   normalised-text equality and embedding similarity against the
 *                   topic's other live items; near-duplicates are DROPPED
 *
 * An item failing a stage stays `draft` with the reason in `validation`. A
 * failure that was only a model call that did not run is marked `retryable`, so
 * a later run validates the same draft again instead of discarding it. Only an
 * item that passes all stages becomes `ready`.
 */

/** Cosine similarity at which a new item counts as a duplicate of an existing one (9.1). */
export const ITEM_DUPLICATE_SIMILARITY = 0.92

export type ValidateDeps = {
  checker: GroundingChecker
  solver: BlindSolver
  /** Null = no embedding model; the text-equality check still runs. */
  embed: EmbedTextsFn | null
  now?: () => Date
}

export type ValidateReport = {
  promoted: string[]
  /** Items that stay drafts: failed a stage (or the check did not run). */
  failed: { id: string; stage: string; reason: string; retryable: boolean }[]
  duplicatesDropped: { id: string; of: string | null; how: "text" | "embedding" }[]
  /** Promoted without a grounding verdict. */
  unverified: number
  grounding: { checked: number; passed: number }
  blindSolve: { checked: number; agreed: number }
  usage: LlmUsage
}

export const emptyValidateReport = (): ValidateReport => ({
  promoted: [],
  failed: [],
  duplicatesDropped: [],
  unverified: 0,
  grounding: { checked: 0, passed: 0 },
  blindSolve: { checked: 0, agreed: 0 },
  usage: EMPTY_USAGE,
})

export function mergeReports(a: ValidateReport, b: ValidateReport): ValidateReport {
  return {
    promoted: [...a.promoted, ...b.promoted],
    failed: [...a.failed, ...b.failed],
    duplicatesDropped: [...a.duplicatesDropped, ...b.duplicatesDropped],
    unverified: a.unverified + b.unverified,
    grounding: { checked: a.grounding.checked + b.grounding.checked, passed: a.grounding.passed + b.grounding.passed },
    blindSolve: { checked: a.blindSolve.checked + b.blindSolve.checked, agreed: a.blindSolve.agreed + b.blindSolve.agreed },
    usage: addUsage(a.usage, b.usage),
  }
}

type Work = {
  stored: StoredItem
  /** The checks recorded so far (code stages). */
  checks: ItemValidationRecord["checks"]
  repairs: number
  generatedBy: string
  chunks: { id: string; text: string; locator?: string }[]
  elementUnverified: boolean
  unverified: boolean
  verdict?: BlindVerdict
}

/** The record of a draft that is waiting for the model stages (also what a budget pause leaves behind). */
export function pendingRecord(args: { checks: ItemValidationRecord["checks"]; repairs: number; generatedBy: string; now?: Date }): ItemValidationRecord {
  return failedRecord({ stage: "grounding", reason: "validation pending", checks: args.checks, repairs: args.repairs, retryable: true, generatedBy: args.generatedBy, now: args.now })
}

async function writeFailure(userId: string, w: Work, record: ItemValidationRecord): Promise<void> {
  await db.update(item).set({ validation: record }).where(and(eq(item.id, w.stored.id), eq(item.userId, userId)))
}

function candidateOf(s: StoredItem): ItemCandidate {
  return { key: s.id, kind: s.kind, elementIds: s.elementIds, level: s.level, payload: s.kind === "card" ? s.payload : (questionBlockOf(s.payload) ?? {}), explanation: (s.payload as { explanation?: string }).explanation, sourceChunkIds: [] }
}

/**
 * Runs stages 4 to 6 on the given drafts of one course and promotes the ones that
 * pass. Returns `ok: false` with the report so far when the budget stops a model
 * call; what was decided before that is already saved and the rest stays a
 * retryable draft.
 */
export async function validateDrafts(args: {
  userId: string
  moduleId: string
  itemIds: string[]
  deps: ValidateDeps
  ctx: FunctionContext
  /** Re-check a FLAGGED item (9.2): no duplicate check, no promotion; the verdict is written to its record only. */
  recheck?: boolean
}): Promise<{ ok: true; report: ValidateReport } | { ok: false; error: GatewayError; report: ValidateReport }> {
  const { userId, moduleId, deps, ctx } = args
  const now = deps.now ?? (() => new Date())
  let report = emptyValidateReport()
  const mod = await db.query.studyModule.findFirst({ where: eq(studyModule.id, moduleId), columns: { profile: true } })
  const notations: readonly Notation[] = mod?.profile?.notations ?? []

  // ---- Load drafts, sources, chunk texts ------------------------------------------------------
  const stored = (await itemsByIds(userId, args.itemIds)).filter((s) => s.status === (args.recheck ? "flagged" : "draft"))
  if (stored.length === 0) return { ok: true, report }
  const sources = await sourcesOfItems(userId, stored.map((s) => s.id))
  const chunkIds = [...new Set([...sources.values()].flatMap((l) => l.map((s) => s.chunkId).filter((c): c is string => Boolean(c))))]
  const chunkById = new Map((await loadChunksByIds(userId, moduleId, chunkIds)).map((c) => [c.id, c]))
  const elementRows = await db
    .select({ id: knowledgeElement.id, details: knowledgeElement.details })
    .from(knowledgeElement)
    .where(inArray(knowledgeElement.id, [...new Set(stored.flatMap((s) => s.elementIds))]))
  const elementUnverified = new Map(elementRows.map((e) => [e.id, (e.details as { verification?: string }).verification === "unverified"]))

  const work: Work[] = []
  for (const s of stored) {
    const prev = s.validation
    const generatedBy = prev?.generatedBy ?? s.promptVersion ?? ""
    const repairs = prev?.repairs ?? 0
    const w: Work = {
      stored: s,
      checks: [],
      repairs,
      generatedBy,
      chunks: (sources.get(s.id) ?? [])
        .map((r) => (r.chunkId ? chunkById.get(r.chunkId) : undefined))
        .filter((c): c is NonNullable<typeof c> => Boolean(c))
        .map((c) => ({ id: c.id, text: c.text, locator: c.locator?.label })),
      elementUnverified: s.elementIds.some((id) => elementUnverified.get(id)),
      unverified: false,
    }
    // Re-run the code stages: they are cheap, and this also types the payload for the model stages.
    const code = runCodeStages(candidateOf(s), { notations })
    if (!code.ok) {
      const rec = failedRecord({ stage: code.failure.stage, reason: code.failure.issues.join("; "), checks: code.checks, repairs, generatedBy, now: now() })
      await writeFailure(userId, w, rec)
      report.failed.push({ id: s.id, stage: code.failure.stage, reason: rec.reason ?? "", retryable: false })
      continue
    }
    w.checks = code.checks
    work.push(w)
  }

  // ---- Stage 4: grounding -----------------------------------------------------------------------
  let live: Work[] = []
  const gItems: Work[] = []
  for (const w of work) {
    if (w.chunks.length === 0) {
      const rec = failedRecord({ stage: "grounding", reason: "source_missing: none of the cited chunks exists any more", checks: [...w.checks, { check: STAGE_CHECK.grounding, ok: false, errors: ["source_missing"] }], repairs: w.repairs, generatedBy: w.generatedBy, now: now() })
      await writeFailure(userId, w, rec)
      report.failed.push({ id: w.stored.id, stage: "grounding", reason: "source_missing", retryable: false })
    } else gItems.push(w)
  }
  const out = gItems.length
    ? await deps.checker.check(
        gItems.map((w) => ({ id: w.stored.id, statement: groundingStatement(w.stored.kind, w.stored.payload), chunks: w.chunks })),
        ctx
      )
    : { ok: true as const, verdicts: [] as GroundingVerdict[], usage: EMPTY_USAGE, version: null }
  report = { ...report, usage: addUsage(report.usage, out.usage) }
  if (!out.ok) return { ok: false, error: out.error, report }
  const verdicts = new Map(out.verdicts.map((v) => [v.id, v]))
  for (const w of gItems) {
    const v = verdicts.get(w.stored.id) ?? { id: w.stored.id, verdict: "unverified" as const }
    if (v.verdict === "unsupported" || v.verdict === "contradicted") {
      report.grounding.checked++
      const reason = `${v.verdict}${v.note ? `: ${v.note}` : ""}`
      const rec = failedRecord({ stage: "grounding", reason, checks: [...w.checks, { check: STAGE_CHECK.grounding, ok: false, errors: [reason] }], repairs: w.repairs, generatedBy: w.generatedBy, now: now() })
      await writeFailure(userId, w, rec)
      report.failed.push({ id: w.stored.id, stage: "grounding", reason, retryable: false })
      continue
    }
    if (v.verdict === "supported") {
      report.grounding.checked++
      report.grounding.passed++
    } else w.unverified = true
    w.checks = [...w.checks, { check: STAGE_CHECK.grounding, ok: true, ...(v.verdict === "unverified" ? { errors: ["not verified: the check did not run"] } : {}) }]
    live.push(w)
  }

  // ---- Stage 5: blind solve ------------------------------------------------------------------------
  const solveItems: BlindSolveItem[] = []
  for (const w of live) {
    const block = w.stored.kind === "question" ? questionBlockOf(w.stored.payload) : null
    if (block && isClosedBlock(block) && isScored(block as never)) {
      solveItems.push({ id: w.stored.id, block: block as never, chunks: w.chunks })
    }
  }
  if (solveItems.length > 0) {
    const solved = await deps.solver.solve(solveItems, ctx)
    report = { ...report, usage: addUsage(report.usage, solved.usage) }
    if (!solved.ok) return { ok: false, error: solved.error, report }
    const byId = new Map(solved.verdicts.map((v) => [v.id, v]))
    const next: Work[] = []
    for (const w of live) {
      const v = byId.get(w.stored.id)
      if (!v) {
        w.checks = [...w.checks]
        next.push(w)
        continue
      }
      w.verdict = v
      if (v.status !== "skipped") report.blindSolve.checked++
      if (v.status === "agreed") report.blindSolve.agreed++
      if (isBlindFailure(v)) {
        const reason = `blind solve: ${v.status}${v.reason ? ` (${v.reason})` : ""}`
        const retryable = v.status === "unchecked"
        const rec = failedRecord({
          stage: "blind_solve",
          reason,
          checks: [...w.checks, { check: STAGE_CHECK.blind_solve, ok: false, errors: [reason] }],
          repairs: w.repairs,
          generatedBy: w.generatedBy,
          retryable,
          now: now(),
          extra: { blindSolve: { agreed: false, ambiguous: v.status === "ambiguous", reason: v.reason }, ...(w.unverified || w.elementUnverified ? { unverified: true } : {}) },
        })
        await writeFailure(userId, w, rec)
        report.failed.push({ id: w.stored.id, stage: "blind_solve", reason, retryable })
        continue
      }
      w.checks = [...w.checks, { check: STAGE_CHECK.blind_solve, ok: true, ...(v.status === "skipped" ? { errors: ["not solvable blind: needs a figure"] } : {}) }]
      next.push(w)
    }
    live = next
  }

  if (args.recheck) {
    for (const w of live) {
      const unverified = w.unverified || w.elementUnverified
      await writeFailure(userId, w, passedRecord({ checks: w.checks, repairs: w.repairs, unverified, generatedBy: w.generatedBy, now: now(), extra: { blindSolve: w.verdict ? { agreed: w.verdict.status === "agreed" } : undefined } }))
      report.promoted.push(w.stored.id)
    }
    return { ok: true, report }
  }

  // ---- Stage 6: duplicates ----------------------------------------------------------------------------
  const elementIds = [...new Set(live.flatMap((w) => w.stored.elementIds))]
  const batchIds = new Set(live.map((w) => w.stored.id))
  const existing = (await itemsOfElements(userId, elementIds)).filter((s) => s.status !== "retired" && !batchIds.has(s.id) && !(s.status === "draft"))
  const embedded = deps.embed && live.length > 0 ? await deps.embed(live.map((w) => embedText(w.stored.kind, w.stored.payload))).catch(() => null) : null
  const pool: { id: string; kind: StoredItem["kind"]; key: string; vector: number[] | null; model: string | null }[] = existing.map((s) => ({
    id: s.id,
    kind: s.kind,
    key: itemKey(s.kind, s.payload),
    vector: s.embedding,
    model: s.embeddingModel,
  }))
  const promote: { w: Work; vector: number[] | null }[] = []
  for (const [i, w] of live.entries()) {
    const key = itemKey(w.stored.kind, w.stored.payload)
    const vector = embedded?.vectors[i] ?? null
    let dup: { id: string | null; how: "text" | "embedding"; similarity: number | null } | null = null
    const same = key ? pool.find((p) => p.kind === w.stored.kind && p.key === key) : undefined
    if (same) dup = { id: same.id, how: "text", similarity: 1 }
    else if (vector && embedded) {
      for (const p of pool) {
        if (p.kind !== w.stored.kind || !p.vector || p.model !== embedded.model) continue
        const sim = cosine(p.vector, vector)
        if (sim >= ITEM_DUPLICATE_SIMILARITY) {
          dup = { id: p.id, how: "embedding", similarity: sim }
          break
        }
      }
    }
    if (dup) {
      report.duplicatesDropped.push({ id: w.stored.id, of: dup.id, how: dup.how })
      continue
    }
    pool.push({ id: w.stored.id, kind: w.stored.kind, key, vector, model: embedded?.model ?? null })
    promote.push({ w, vector })
  }
  const dropped = report.duplicatesDropped.map((d) => d.id).filter((id) => batchIds.has(id))
  if (dropped.length > 0) await deleteItems(userId, dropped)

  // ---- Promotion ---------------------------------------------------------------------------------------
  await db.transaction(async (tx) => {
    for (const { w, vector } of promote) {
      const unverified = w.unverified || w.elementUnverified
      const record = passedRecord({
        checks: w.checks,
        repairs: w.repairs,
        unverified,
        generatedBy: w.generatedBy,
        now: now(),
        extra: w.verdict ? { blindSolve: { agreed: w.verdict.status === "agreed" } } : undefined,
      })
      await tx
        .update(item)
        .set({ status: "ready", validation: record, ...(vector && embedded ? { embedding: vector, embeddingModel: embedded.model } : {}) })
        .where(and(eq(item.id, w.stored.id), eq(item.userId, userId)))
      report.promoted.push(w.stored.id)
      if (unverified) report.unverified++
    }
  })
  return { ok: true, report }
}

