import { z } from "zod"
import { classifyAssignmentText, type IntegrityVerdict } from "@/lib/grading/integrity"
import { evidenceInAnswer, cleanEvidence } from "@/lib/grading/evidence"
import { citationsFor, normalizeCoachFeedback } from "@/lib/grading/postprocess"
import { recallAttemptPlan, type RecallStatus } from "@/lib/grading/recall-mapping"
import type { GradingChunk, GradingProfile } from "@/lib/grading/types"
import type { FunctionContext } from "@/lib/knowledge/types"
import type { SourceCitation } from "@/lib/model"
import { buildEnvelope, type FunctionEnvelope } from "../envelope"
import * as gateway from "../gateway"
import { composePrompt } from "../prompts"
import { createDataWrapper, wrapChunks, wrapLearnerText } from "../untrusted"
import { addUsage, EMPTY_USAGE, type GatewayError, type LlmUsage } from "../types"
import type { GroundingChecker } from "./check-grounding"
import { judgeAgainstSources, trimChunks } from "./coach-common"

/**
 * F14 "Free recall check" (spec 4.3, tier L). The learner wrote a brain dump
 * of a topic; the function reports covered elements (with the matching quote),
 * missed elements and errors (statements that contradict the sources, with the
 * source), in the fixed feedback order. Prompt files: `prompts/F14/`.
 *
 * Server rules on top of the model's answer: quotes must occur in the dump
 * (otherwise `covered`/`wrong` become `missed`); an accusation of error needs a
 * source (the grounding check must find the quote contradicted); a pasted
 * assignment is not graded but returned as an integrity outcome (9.2).
 * `src/lib/grading/recall-mapping.ts` documents how the result maps to attempts.
 */

export const FUNCTION_ID = "F14" as const
export const MIN_DUMP_CHARS = 10
const MAX_DUMP_CHARS = 8_000
export const MAX_RECALL_ELEMENTS = 40

export const recallModelSchema = z.object({
  assignmentTask: z.boolean(),
  elements: z
    .array(
      z.object({
        id: z.string().max(40),
        status: z.enum(["covered", "wrong", "missed"]),
        quote: z.string().max(700).nullable(),
        note: z.string().max(400).nullable(),
      })
    )
    .max(80),
  errors: z
    .array(
      z.object({
        quote: z.string().max(700),
        elementId: z.string().max(40).nullable(),
        note: z.string().max(500),
        sourceChunkId: z.string().max(80).nullable(),
      })
    )
    .max(20),
  feedback: z.object({
    right: z.string().max(1500).nullable(),
    missing: z.string().max(1500).nullable(),
    wrong: z.string().max(1500).nullable(),
  }),
  sourceChunkIds: z.array(z.string().max(80)).max(10),
  confidence: z.number().min(0).max(1),
})
export type RecallModelOutput = z.infer<typeof recallModelSchema>

export type RecallElementInput = { id: string; title: string; statement: string }

export type FreeRecallInput = {
  topicTitle: string
  elements: RecallElementInput[]
  chunks: GradingChunk[]
  dump: string
  profile: GradingProfile
}

export type RecallResult = {
  covered: { elementId: string; title: string; quote: string }[]
  missed: { elementId: string; title: string }[]
  /** Elements the dump states wrongly (a verified contradiction of the sources). */
  wrong: { elementId: string; title: string; quote: string }[]
  /** Statements that contradict the sources, with where the material says otherwise. */
  errors: { quote: string; elementId: string | null; note: string; sources: SourceCitation[] }[]
  feedback: { right: string | null; missing: string | null; wrong: string | null }
  sources: SourceCitation[]
  confidence: number
  /** Quotes of the model that were not in the dump and were therefore discarded. */
  discardedQuotes: number
}

export type FreeRecallContext = FunctionContext & { checker?: GroundingChecker }

export type FreeRecallOutcome =
  | { ok: true; kind: "checked"; envelope: FunctionEnvelope<RecallResult>; usage: LlmUsage; cached: boolean }
  /** The text looks like a pasted assignment (9.2): nothing was graded, offer explanation, method outline, similar practice. */
  | { ok: true; kind: "integrity"; verdict: IntegrityVerdict; usage: LlmUsage }
  | { ok: false; error: GatewayError; usage: LlmUsage }

const invalid = (reason: string, message: string): FreeRecallOutcome => ({
  ok: false,
  error: { kind: "invalid_output", reason, message },
  usage: EMPTY_USAGE,
})

/** The model's tag for the i-th element. */
export const elementTag = (i: number) => `K${i + 1}`

export async function checkFreeRecall(input: FreeRecallInput, ctx: FreeRecallContext): Promise<FreeRecallOutcome> {
  const dump = input.dump.trim().slice(0, MAX_DUMP_CHARS)
  if (dump.length < MIN_DUMP_CHARS) return invalid("empty_input", "There is nothing to check yet.")
  if (input.elements.length === 0) return invalid("no_elements", "This topic has no knowledge elements yet.")
  const integrity = classifyAssignmentText(dump)
  if (integrity.assignmentTask) return { ok: true, kind: "integrity", verdict: integrity, usage: EMPTY_USAGE }

  const elements = input.elements.slice(0, MAX_RECALL_ELEMENTS)
  const tagToElement = new Map(elements.map((e, i) => [elementTag(i), e]))
  const chunks = trimChunks(input.chunks)
  const language = ctx.language ?? input.profile.language

  const wrapper = createDataWrapper([dump, ...elements.map((e) => e.statement), ...chunks.map((c) => c.text)])
  const elementsText = elements.map((e, i) => `${elementTag(i)} "${e.title.trim()}": ${e.statement.trim()}`).join("\n")
  const composed = await composePrompt(FUNCTION_ID, {
    nonce: wrapper.nonce,
    language,
    vars: {
      topic_title: input.topicTitle.replace(/\s+/g, " ").trim(),
      strictness: input.profile.terminologyStrictness,
      elements_block: wrapper.wrap("other", elementsText, { label: "knowledge elements" }),
      chunks_block: chunks.length
        ? wrapChunks(wrapper, chunks.map((c) => ({ ...c, locator: c.locator?.label, headingPath: c.heading })))
        : "(no source excerpts available)",
      dump_block: wrapLearnerText(wrapper, dump, "brain dump"),
    },
  })
  const res = await gateway.generate({
    functionId: FUNCTION_ID,
    tier: "L",
    system: composed.system,
    messages: [{ role: "user", content: composed.task }],
    schema: recallModelSchema,
    temperature: 0,
    maxOutputTokens: 2_500,
    userId: ctx.userId,
    moduleId: ctx.moduleId,
    jobId: ctx.jobId,
    promptVersion: composed.version,
    dataNonce: wrapper.nonce,
  })
  let usage = res.usage
  await ctx.onUsage?.(res.usage, res.model)
  if (!res.ok) return { ok: false, error: res.error, usage }
  if (!res.json) return { ok: false, error: { kind: "invalid_output", message: "The model returned no result." }, usage }
  const json = res.json

  // The model's own integrity flag (what the heuristic missed): nothing is graded.
  if (json.assignmentTask) {
    return { ok: true, kind: "integrity", verdict: { ...integrity, assignmentTask: true }, usage }
  }

  // 1. Element statuses, one per element, quotes verified.
  let discarded = 0
  const byTag = new Map(json.elements.map((e) => [e.id, e]))
  type Judged = { status: RecallStatus; quote: string | null }
  const judged = new Map<string, Judged>()
  for (const [tag] of tagToElement) {
    const e = byTag.get(tag)
    if (!e || e.status === "missed") {
      judged.set(tag, { status: "missed", quote: null })
      continue
    }
    if (!evidenceInAnswer(dump, e.quote)) {
      discarded++
      judged.set(tag, { status: "missed", quote: null })
      continue
    }
    judged.set(tag, { status: e.status, quote: cleanEvidence(e.quote as string) })
  }

  // 2. Errors: verified quote; an error needs a source.
  const knownChunks = new Set(chunks.map((c) => c.id))
  type Accusation = { key: string; quote: string; tag: string | null; note: string; chunkId: string | null }
  const accusations: Accusation[] = []
  for (const [tag, j] of judged) {
    if (j.status === "wrong") {
      accusations.push({ key: tag, quote: j.quote as string, tag, note: byTag.get(tag)?.note ?? "", chunkId: null })
    }
  }
  json.errors.forEach((e, i) => {
    if (!evidenceInAnswer(dump, e.quote)) {
      discarded++
      return
    }
    const tag = e.elementId && tagToElement.has(e.elementId) ? e.elementId : null
    const clean = cleanEvidence(e.quote)
    const same = accusations.find((a) => a.tag !== null && a.tag === tag && a.quote === clean)
    if (same) {
      // The element verdict and the error list name the same statement: keep one, with the better explanation and source.
      if (!same.note.trim()) same.note = e.note
      if (!same.chunkId && e.sourceChunkId && knownChunks.has(e.sourceChunkId)) same.chunkId = e.sourceChunkId
      return
    }
    accusations.push({ key: `e${i}`, quote: clean, tag, note: e.note, chunkId: e.sourceChunkId && knownChunks.has(e.sourceChunkId) ? e.sourceChunkId : null })
  })
  const judgement = await judgeAgainstSources(
    accusations.map((a) => ({ id: a.key, statement: a.quote })),
    chunks,
    { userId: ctx.userId, moduleId: ctx.moduleId, jobId: ctx.jobId, onUsage: ctx.onUsage, language },
    ctx.checker
  )
  usage = addUsage(usage, judgement.usage)
  if (!judgement.ok) return { ok: false, error: judgement.error, usage }
  const errors: RecallResult["errors"] = []
  for (const a of accusations) {
    const v = judgement.verdicts.get(a.key)
    const verdict = v?.verdict ?? "unverified"
    const stands = verdict === "contradicted" || verdict === "unverified"
    if (a.tag && judged.get(a.tag)?.status === "wrong" && !stands) {
      // Withdrawn: the sources back it (covered) or do not speak to it (missed).
      judged.set(a.tag, verdict === "supported" ? { status: "covered", quote: a.quote } : { status: "missed", quote: null })
    }
    if (!stands) continue
    const note = a.note.trim() || v?.note || ""
    errors.push({
      quote: a.quote,
      elementId: a.tag ? tagToElement.get(a.tag)!.id : null,
      note,
      sources: citationsFor(a.chunkId ? [a.chunkId] : [], chunks),
    })
  }

  // 3. Result.
  const covered: RecallResult["covered"] = []
  const missed: RecallResult["missed"] = []
  const wrong: RecallResult["wrong"] = []
  for (const [tag, e] of tagToElement) {
    const j = judged.get(tag)!
    if (j.status === "covered") covered.push({ elementId: e.id, title: e.title, quote: j.quote as string })
    else if (j.status === "wrong") wrong.push({ elementId: e.id, title: e.title, quote: j.quote as string })
    else missed.push({ elementId: e.id, title: e.title })
  }
  const wrongNotes = errors.map((e) => e.note).filter(Boolean)
  const result: RecallResult = {
    covered,
    missed,
    wrong,
    errors,
    feedback: normalizeCoachFeedback(json.feedback, {
      hasRight: covered.length > 0,
      open: missed.map((m) => m.title),
      wrongNotes: errors.length > 0 && wrongNotes.length === 0 ? wrong.map((w) => w.title) : wrongNotes,
    }),
    sources: citationsFor([...json.sourceChunkIds, ...errors.flatMap((e) => e.sources.map((s) => s.chunkId))], chunks),
    confidence: Math.min(1, Math.max(0, json.confidence)),
    discardedQuotes: discarded,
  }
  return {
    ok: true,
    kind: "checked",
    cached: res.cached,
    usage,
    envelope: buildEnvelope({
      functionId: FUNCTION_ID,
      promptVersion: composed.version,
      language: language ?? "",
      result,
      sources: result.sources.map((s) => ({ chunk_id: s.chunkId, material_id: s.materialId, ...(s.locator ? { locator: s.locator.label } : {}) })),
      usage,
      model: res.model,
    }),
  }
}

/** The attempts a result implies (see `recall-mapping.ts`): covered → good, wrong → again, missed → none. */
export function attemptsForRecall(result: RecallResult) {
  return recallAttemptPlan([
    ...result.covered.map((c) => ({ elementId: c.elementId, status: "covered" as const })),
    ...result.wrong.map((w) => ({ elementId: w.elementId, status: "wrong" as const })),
    ...result.missed.map((m) => ({ elementId: m.elementId, status: "missed" as const })),
  ])
}
