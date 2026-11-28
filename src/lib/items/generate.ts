import "server-only"
import { gatewayBlindSolver, type BlindSolver } from "@/lib/checks/blind-solve"
import type { EmbedTextsFn } from "@/lib/knowledge/elements"
import { gatewayEmbedder } from "@/lib/knowledge/elements"
import type { FunctionContext, PromptChunk } from "@/lib/knowledge/types"
import { gatewayGroundingChecker, skipGroundingChecker, type GroundingChecker } from "@/lib/llm/functions/check-grounding"
import { generateQuestions } from "@/lib/llm/functions/generate-questions"
import { generateRecallCards } from "@/lib/llm/functions/generate-recall-cards"
import { inSmallModelMode } from "@/lib/llm/tiers"
import { addUsage, EMPTY_USAGE, type GatewayError, type LlmUsage } from "@/lib/llm/types"
import type { CognitiveLevel, Notation } from "@/lib/model"
import { cardCandidates, questionCandidates } from "./adapters"
import { allowedForms } from "./forms"
import { BATCH, cardTarget, levelTargets, missingByLevel, planSlots, questionTarget, type Slot } from "./mix"
import { failedRecord, screenCandidates, type Screened } from "./pipeline"
import {
  attemptedItemIds,
  deleteItems,
  insertDraftItems,
  itemsOfElements,
  loadTopicContext,
  retireItems,
  type ElementCtx,
  type NewItem,
  type StoredItem,
  type TopicContext,
} from "./store"
import { emptyValidateReport, mergeReports, pendingRecord, validateDrafts, type ValidateDeps, type ValidateReport } from "./validate"
import type { ItemMeta } from "./types"

/**
 * Idempotent generation of cards (F06) and questions (F07) for ONE topic,
 * the unit of work of the `generate-items` AI job.
 *
 * Counts are decided here, not by the model: one card per element (two for a long
 * statement), `questionTarget` questions per topic split 30/40/30 over the levels
 * (`mix.ts`). What already exists counts: a re-run asks only for what is missing,
 * so it never duplicates and a finished topic costs nothing. Items the learner
 * edited or attempted, and legacy, Anki and hand-written items, are never changed
 * or retired. `regenerate` asks the model again past the cache and first retires
 * the unedited, unattempted generated items of the requested kinds.
 */

export type ItemKinds = ("cards" | "questions")[]

export type GenerateDeps = {
  checker?: GroundingChecker
  solver?: BlindSolver
  /** `null` skips the embedding similarity part of the duplicate check. */
  embed?: EmbedTextsFn | null
  smallModelMode?: () => Promise<boolean>
  now?: () => Date
  /** Called when a phase starts (job progress). */
  onStage?: (stage: "cards" | "questions") => void | Promise<void>
  cards?: typeof generateRecallCards
  questions?: typeof generateQuestions
}

export type KindReport = {
  /** Cards or question slots asked for. */
  requested: number
  /** What the model returned for them (after dropping unknown/extra entries). */
  candidates: number
  repairCalls: number
  /** Passed the code stages on the first try / after the repair round. */
  codeFirstTry: number
  codeAfterRepair: number
  /** Failed the code stages for good: kept as drafts with the reason. */
  codeFailed: { key: string; stage: string; reason: string }[]
  validation: ValidateReport
  usage: LlmUsage
}

export type TopicItemsReport =
  | { state: "skipped"; reason: "gone" | "no_elements" }
  | {
      state: "done"
      elements: number
      /** Drafts of earlier runs that were removed (failed for good) or re-validated (waited on a model call). */
      cleanup: { discarded: number; revalidated: number; retired: number }
      cards: KindReport | null
      questions: KindReport | null
      usage: LlmUsage
      /** Live (`ready`) items of the topic afterwards. */
      ready: { cards: number; questions: number; byLevel: Record<CognitiveLevel, number> }
    }

const emptyKind = (requested = 0): KindReport => ({
  requested,
  candidates: 0,
  repairCalls: 0,
  codeFirstTry: 0,
  codeAfterRepair: 0,
  codeFailed: [],
  validation: emptyValidateReport(),
  usage: EMPTY_USAGE,
})

const CARD_BATCH = BATCH.cards
const QUESTION_BATCH = BATCH.questions
const MAX_CHUNKS_PER_ELEMENT = BATCH.chunksPerElement
const MAX_CHUNKS_PER_CALL = BATCH.chunksPerCall

type Result<T> = { ok: true; value: T } | { ok: false; error: GatewayError }

const isEdited = (s: StoredItem) => (s.payload as { meta?: ItemMeta } | null)?.meta?.edited === true

/** Live items count toward the targets: ready, whatever their origin. Flagged, retired and draft items do not. */
function live(items: StoredItem[], kind: StoredItem["kind"]): StoredItem[] {
  return items.filter((i) => i.kind === kind && i.status === "ready")
}

function chunksFor(topic: TopicContext, elements: ElementCtx[]): PromptChunk[] {
  const out: PromptChunk[] = []
  const seen = new Set<string>()
  for (const e of elements) {
    for (const id of e.chunkIds.slice(0, MAX_CHUNKS_PER_ELEMENT)) {
      const c = topic.chunks.get(id)
      if (c && !seen.has(id) && out.length < MAX_CHUNKS_PER_CALL) {
        seen.add(id)
        out.push(c)
      }
    }
  }
  return out
}

function sourcesOf(topic: TopicContext, ids: string[]): NewItem["sources"] {
  return ids.map((id) => topic.chunks.get(id)).filter((c): c is PromptChunk => Boolean(c)).map((chunk) => ({ chunk }))
}

/** Persists the outcome of the code stages: passed ones as pending drafts, failed ones as drafts with their reason. */
async function persistScreened(args: {
  userId: string
  topic: TopicContext
  screened: Screened
  promptVersion: string
  now: () => Date
}): Promise<{ pendingIds: string[]; failed: KindReport["codeFailed"] }> {
  const { userId, topic, screened, promptVersion } = args
  const rows: NewItem[] = []
  const pendingIndex: number[] = []
  const failed: KindReport["codeFailed"] = []
  for (const p of screened.passed) {
    pendingIndex.push(rows.length)
    rows.push({
      userId,
      moduleId: topic.module.id,
      kind: p.candidate.kind,
      level: p.candidate.level,
      payload: p.payload,
      validation: pendingRecord({ checks: p.checks, repairs: p.repaired ? 1 : 0, generatedBy: promptVersion, now: args.now() }),
      promptVersion,
      elementIds: p.candidate.elementIds,
      sources: sourcesOf(topic, p.candidate.sourceChunkIds),
    })
  }
  for (const f of screened.failed) {
    const reason = f.failure.issues.join("; ")
    failed.push({ key: f.candidate.key, stage: f.failure.stage, reason })
    rows.push({
      userId,
      moduleId: topic.module.id,
      kind: f.candidate.kind,
      level: f.candidate.level,
      // The payload may not even pass the schema; as a hidden draft it is kept as the model wrote it.
      payload: f.candidate.kind === "card" ? f.candidate.payload : { block: f.candidate.payload, explanation: f.candidate.explanation },
      validation: failedRecord({ stage: f.failure.stage, reason, checks: f.checks, repairs: f.repaired ? 1 : 0, generatedBy: promptVersion, now: args.now() }),
      promptVersion,
      elementIds: f.candidate.elementIds,
      sources: sourcesOf(topic, f.candidate.sourceChunkIds),
    })
  }
  const ids = await insertDraftItems(rows)
  return { pendingIds: pendingIndex.map((i) => ids[i] as string), failed }
}

export async function generateItemsForTopic(
  args: { userId: string; topicId: string; kinds: ItemKinds; regenerate?: boolean },
  ctx: FunctionContext,
  deps: GenerateDeps = {}
): Promise<Result<TopicItemsReport>> {
  const { userId, topicId } = args
  const now = deps.now ?? (() => new Date())
  const topic = await loadTopicContext(userId, topicId)
  if (!topic) return { ok: true, value: { state: "skipped", reason: "gone" } }
  if (topic.elements.length === 0) return { ok: true, value: { state: "skipped", reason: "no_elements" } }

  const fctx: FunctionContext = { ...ctx, userId, moduleId: topic.module.id, language: topic.module.language ?? undefined }
  const small = await (deps.smallModelMode ?? inSmallModelMode)()
  const validateDeps: ValidateDeps = {
    checker: deps.checker ?? (small ? skipGroundingChecker : gatewayGroundingChecker),
    solver: deps.solver ?? gatewayBlindSolver({ functionId: "F07", bypassCache: args.regenerate === true }),
    embed: deps.embed === undefined ? gatewayEmbedder(fctx) : deps.embed,
    now,
  }
  const notations: readonly Notation[] = topic.module.profile?.notations ?? []
  const wantCards = args.kinds.includes("cards")
  const wantQuestions = args.kinds.includes("questions")
  const elementIds = topic.elements.map((e) => e.id)
  const cleanup = { discarded: 0, revalidated: 0, retired: 0 }
  let usage = EMPTY_USAGE
  const pause = (error: GatewayError): Result<TopicItemsReport> => ({ ok: false, error })

  // ---- Housekeeping: regenerate, drafts of earlier runs ------------------------------------------
  let items = await itemsOfElements(userId, elementIds)
  const scope = items.filter((i) => (i.kind === "card" ? wantCards : wantQuestions) && i.origin === "generated")
  const attempted = await attemptedItemIds(userId, scope.map((i) => i.id))
  if (args.regenerate) {
    const retire = scope.filter((i) => i.status === "ready" && !isEdited(i) && !attempted.has(i.id)).map((i) => i.id)
    await retireItems(userId, retire)
    cleanup.retired = retire.length
  }
  const stale = scope.filter((i) => i.status === "draft" && !i.validation?.retryable && !attempted.has(i.id)).map((i) => i.id)
  cleanup.discarded = await deleteItems(userId, stale)
  const waiting = scope.filter((i) => i.status === "draft" && i.validation?.retryable === true).map((i) => i.id)
  let carried = emptyValidateReport()
  if (waiting.length > 0) {
    // Drafts that only waited for a model call (budget stop, failed call): validate them now instead of paying for new ones.
    const res = await validateDrafts({ userId, moduleId: topic.module.id, itemIds: waiting, deps: validateDeps, ctx: fctx })
    carried = res.report
    usage = addUsage(usage, res.report.usage)
    cleanup.revalidated = waiting.length
    if (!res.ok) return pause(res.error)
  }
  items = await itemsOfElements(userId, elementIds)

  let cardReport: KindReport | null = null
  let questionReport: KindReport | null = null

  // ---- F06 cards -----------------------------------------------------------------------------------
  if (wantCards) {
    await deps.onStage?.("cards")
    const cards = live(items, "card")
    const perElement = new Map<string, number>()
    for (const c of cards) for (const id of c.elementIds) perElement.set(id, (perElement.get(id) ?? 0) + 1)
    const needs = topic.elements
      .map((e) => ({ e, wanted: Math.max(0, cardTarget(e.statement) - (perElement.get(e.id) ?? 0)) }))
      .filter((n) => n.wanted > 0)
    const report = emptyKind(needs.reduce((s, n) => s + n.wanted, 0))
    cardReport = report
    report.validation = mergeReports(report.validation, carried)
    carried = emptyValidateReport()
    const run = deps.cards ?? generateRecallCards
    for (let i = 0; i < needs.length; i += CARD_BATCH) {
      await fctx.checkpoint?.()
      const batch = needs.slice(i, i + CARD_BATCH)
      const out = await run(
        {
          topic: { title: topic.topic.title },
          elements: batch.map((n) => ({ id: n.e.id, type: n.e.type, title: n.e.title, statement: n.e.statement, wanted: n.wanted, chunkIds: n.e.chunkIds })),
          chunks: chunksFor(topic, batch.map((n) => n.e)),
          profile: topic.module.profile,
          bypassCache: args.regenerate === true,
        },
        fctx
      )
      usage = addUsage(usage, out.usage)
      report.usage = addUsage(report.usage, out.usage)
      if (!out.ok) return { ok: false, error: out.error }
      const version = `F06@${out.envelope.prompt_version}`
      const meta: ItemMeta = { language: topic.module.language ?? undefined }
      const { candidates, repair } = cardCandidates(out.run, meta)
      report.candidates += candidates.length
      const screened = await screenCandidates(candidates, { notations, repair })
      usage = addUsage(usage, screened.usage)
      report.usage = addUsage(report.usage, screened.usage)
      report.repairCalls += screened.repairs
      report.codeFirstTry += screened.passed.filter((p) => !p.repaired).length
      report.codeAfterRepair += screened.passed.filter((p) => p.repaired).length
      const persisted = await persistScreened({ userId, topic, screened, promptVersion: version, now })
      report.codeFailed.push(...persisted.failed)
      if (screened.error) return pause(screened.error)
      const res = await validateDrafts({ userId, moduleId: topic.module.id, itemIds: persisted.pendingIds, deps: validateDeps, ctx: fctx })
      report.validation = mergeReports(report.validation, res.report)
      usage = addUsage(usage, res.report.usage)
      if (!res.ok) return pause(res.error)
    }
  }

  // ---- F07 questions -----------------------------------------------------------------------------------
  if (wantQuestions) {
    await deps.onStage?.("questions")
    items = await itemsOfElements(userId, elementIds)
    const questions = live(items, "question")
    const perElement = new Map<string, number>()
    const byLevel: Record<CognitiveLevel, number> = { recall: 0, understand: 0, apply: 0 }
    for (const q of questions) {
      byLevel[q.level]++
      for (const id of q.elementIds) perElement.set(id, (perElement.get(id) ?? 0) + 1)
    }
    const target = levelTargets(questionTarget(topic.elements.length))
    const missing = missingByLevel(target, byLevel)
    const slots: Slot[] = planSlots({
      elements: topic.elements.map((e) => ({ id: e.id, type: e.type, difficulty: e.difficulty })),
      existing: perElement,
      missing,
    })
    const report = emptyKind(slots.length)
    questionReport = report
    report.validation = mergeReports(report.validation, carried)
    carried = emptyValidateReport()
    const elementById = new Map(topic.elements.map((e) => [e.id, e]))
    const run = deps.questions ?? generateQuestions
    // Cluster by element so a batch shares its chunks.
    const ordered = [...slots].sort((a, b) => (a.elementId < b.elementId ? -1 : a.elementId > b.elementId ? 1 : 0))
    for (let i = 0; i < ordered.length; i += QUESTION_BATCH) {
      await fctx.checkpoint?.()
      const batch = ordered.slice(i, i + QUESTION_BATCH)
      const involved = [...new Set(batch.map((s) => s.elementId))].map((id) => elementById.get(id)!)
      const slotInputs = batch.map((s) => ({
        key: s.key,
        elementId: s.elementId,
        level: s.level,
        forms: allowedForms(elementById.get(s.elementId)!.type, s.level, { notations, examFormat: topic.exam.format }),
      }))
      const out = await run(
        {
          topic: { title: topic.topic.title },
          slots: slotInputs,
          elements: involved.map((e) => ({ id: e.id, type: e.type, title: e.title, statement: e.statement, chunkIds: e.chunkIds.slice(0, MAX_CHUNKS_PER_ELEMENT) })),
          siblings: topic.elements.filter((e) => !involved.some((x) => x.id === e.id)).map((e) => ({ title: e.title, statement: e.statement })),
          chunks: chunksFor(topic, involved),
          profile: topic.module.profile,
          exam: topic.exam,
          bypassCache: args.regenerate === true,
        },
        fctx
      )
      usage = addUsage(usage, out.usage)
      report.usage = addUsage(report.usage, out.usage)
      if (!out.ok) return { ok: false, error: out.error }
      const version = `F07@${out.envelope.prompt_version}`
      const meta: ItemMeta = { language: topic.module.language ?? undefined }
      const { candidates, repair } = questionCandidates(out.run, meta)
      report.candidates += candidates.length
      const screened = await screenCandidates(candidates, { notations, repair })
      usage = addUsage(usage, screened.usage)
      report.usage = addUsage(report.usage, screened.usage)
      report.repairCalls += screened.repairs
      report.codeFirstTry += screened.passed.filter((p) => !p.repaired).length
      report.codeAfterRepair += screened.passed.filter((p) => p.repaired).length
      const persisted = await persistScreened({ userId, topic, screened, promptVersion: version, now })
      report.codeFailed.push(...persisted.failed)
      if (screened.error) return pause(screened.error)
      const res = await validateDrafts({ userId, moduleId: topic.module.id, itemIds: persisted.pendingIds, deps: validateDeps, ctx: fctx })
      report.validation = mergeReports(report.validation, res.report)
      usage = addUsage(usage, res.report.usage)
      if (!res.ok) return pause(res.error)
    }
  }

  // ---- Result -----------------------------------------------------------------------------------------
  const finalItems = await itemsOfElements(userId, elementIds)
  const readyQuestions = live(finalItems, "question")
  const byLevel: Record<CognitiveLevel, number> = { recall: 0, understand: 0, apply: 0 }
  for (const q of readyQuestions) byLevel[q.level]++
  return {
    ok: true,
    value: {
      state: "done",
      elements: topic.elements.length,
      cleanup,
      cards: cardReport,
      questions: questionReport,
      usage,
      ready: { cards: live(finalItems, "card").length, questions: readyQuestions.length, byLevel },
    },
  }
}

