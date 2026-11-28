import { z } from "zod"
import { classifyAssignmentText, type IntegrityVerdict } from "@/lib/grading/integrity"
import { cleanEvidence, evidenceInAnswer } from "@/lib/grading/evidence"
import { citationsFor, normalizeCoachFeedback } from "@/lib/grading/postprocess"
import { explainScore, type KeyPointStatus } from "@/lib/grading/recall-mapping"
import type { GradingChunk, GradingProfile } from "@/lib/grading/types"
import type { FunctionContext } from "@/lib/knowledge/types"
import type { SourceCitation } from "@/lib/model"
import { buildEnvelope, type FunctionEnvelope } from "../envelope"
import * as gateway from "../gateway"
import { composePrompt } from "../prompts"
import { createDataWrapper, wrapChunks, wrapLearnerText } from "../untrusted"
import { addUsage, EMPTY_USAGE, type GatewayError, type LlmUsage } from "../types"
import type { GroundingChecker } from "./check-grounding"
import { judgeAgainstSources, normalizeFollowUp, trimChunks } from "./coach-common"

/**
 * F15 "Explain-it gap analysis" (spec 4.3, tier L). One knowledge element and
 * the learner's explanation in text (a transcript is the caller's job) →
 * covered, missing, wrong and exactly one follow-up question. Prompt files:
 * `prompts/F15/`. Server rules: quotes must occur in the explanation; a `wrong`
 * key point needs a source (grounding check finds the quote contradicted);
 * a pasted assignment returns an integrity outcome (9.2).
 */

export const FUNCTION_ID = "F15" as const
export const MIN_EXPLANATION_CHARS = 10
const MAX_EXPLANATION_CHARS = 6_000

export const explainModelSchema = z.object({
  assignmentTask: z.boolean(),
  keyPoints: z
    .array(
      z.object({
        point: z.string().max(400),
        status: z.enum(["covered", "partly", "missing", "wrong"]),
        quote: z.string().max(700).nullable(),
      })
    )
    .max(10),
  followUpQuestion: z.string().max(500),
  feedback: z.object({
    right: z.string().max(1500).nullable(),
    missing: z.string().max(1500).nullable(),
    wrong: z.string().max(1500).nullable(),
  }),
  sourceChunkIds: z.array(z.string().max(80)).max(8),
  confidence: z.number().min(0).max(1),
})
export type ExplainModelOutput = z.infer<typeof explainModelSchema>

export type ExplainElementInput = {
  id: string
  title: string
  statement: string
  type?: string
  details?: Record<string, unknown>
}

export type ExplainInput = {
  element: ExplainElementInput
  chunks: GradingChunk[]
  explanation: string
  profile: GradingProfile
}

export type ExplainResult = {
  keyPoints: { point: string; status: KeyPointStatus; quote: string | null }[]
  covered: { point: string; quote: string }[]
  missing: { point: string }[]
  wrong: { point: string; quote: string }[]
  /** Exactly one question. */
  followUpQuestion: string
  feedback: { right: string | null; missing: string | null; wrong: string | null }
  sources: SourceCitation[]
  /** 0-100; maps to the FSRS rating with the thresholds of 7.4 (see recall-mapping.ts). */
  score: number
  maxScore: 100
  confidence: number
  discardedQuotes: number
}

export type ExplainContext = FunctionContext & { checker?: GroundingChecker }

export type ExplainOutcome =
  | { ok: true; kind: "checked"; envelope: FunctionEnvelope<ExplainResult>; usage: LlmUsage; cached: boolean }
  | { ok: true; kind: "integrity"; verdict: IntegrityVerdict; usage: LlmUsage }
  | { ok: false; error: GatewayError; usage: LlmUsage }

export async function explainGap(input: ExplainInput, ctx: ExplainContext): Promise<ExplainOutcome> {
  const explanation = input.explanation.trim().slice(0, MAX_EXPLANATION_CHARS)
  if (explanation.length < MIN_EXPLANATION_CHARS) {
    return { ok: false, error: { kind: "invalid_output", reason: "empty_input", message: "There is nothing to check yet." }, usage: EMPTY_USAGE }
  }
  const integrity = classifyAssignmentText(explanation)
  if (integrity.assignmentTask) return { ok: true, kind: "integrity", verdict: integrity, usage: EMPTY_USAGE }

  const chunks = trimChunks(input.chunks)
  const language = ctx.language ?? input.profile.language
  const e = input.element
  const wrapper = createDataWrapper([explanation, e.statement, ...chunks.map((c) => c.text)])
  const elementText = [
    `Title: ${e.title.trim()}`,
    ...(e.type ? [`Type: ${e.type}`] : []),
    `Statement: ${e.statement.trim()}`,
    ...(e.details && Object.keys(e.details).length ? [`Details: ${JSON.stringify(e.details).slice(0, 800)}`] : []),
  ].join("\n")
  const composed = await composePrompt(FUNCTION_ID, {
    nonce: wrapper.nonce,
    language,
    vars: {
      strictness: input.profile.terminologyStrictness,
      element_block: wrapper.wrap("other", elementText, { label: "knowledge element" }),
      chunks_block: chunks.length
        ? wrapChunks(wrapper, chunks.map((c) => ({ ...c, locator: c.locator?.label, headingPath: c.heading })))
        : "(no source excerpts available)",
      explanation_block: wrapLearnerText(wrapper, explanation, "explanation"),
    },
  })
  const res = await gateway.generate({
    functionId: FUNCTION_ID,
    tier: "L",
    system: composed.system,
    messages: [{ role: "user", content: composed.task }],
    schema: explainModelSchema,
    temperature: 0,
    maxOutputTokens: 1_800,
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
  if (json.assignmentTask) return { ok: true, kind: "integrity", verdict: { ...integrity, assignmentTask: true }, usage }

  // Quotes must be the learner's words; otherwise the key point counts as missing.
  let discarded = 0
  const points = json.keyPoints.map((k) => {
    if (k.status === "missing") return { point: k.point, status: "missing" as KeyPointStatus, quote: null as string | null }
    if (!evidenceInAnswer(explanation, k.quote)) {
      discarded++
      return { point: k.point, status: "missing" as KeyPointStatus, quote: null }
    }
    return { point: k.point, status: k.status as KeyPointStatus, quote: cleanEvidence(k.quote as string) }
  })

  // "Wrong" needs a source: the grounding check must find the quote contradicted.
  const wrongIdx = points.flatMap((p, i) => (p.status === "wrong" ? [i] : []))
  const notes: string[] = []
  if (wrongIdx.length > 0) {
    const j = await judgeAgainstSources(
      wrongIdx.map((i) => ({ id: `p${i}`, statement: points[i]!.quote as string })),
      chunks,
      { userId: ctx.userId, moduleId: ctx.moduleId, jobId: ctx.jobId, onUsage: ctx.onUsage, language },
      ctx.checker
    )
    usage = addUsage(usage, j.usage)
    if (!j.ok) return { ok: false, error: j.error, usage }
    for (const i of wrongIdx) {
      const v = j.verdicts.get(`p${i}`)
      const verdict = v?.verdict ?? "unverified"
      if (verdict === "contradicted" || verdict === "unverified") {
        if (v?.note) notes.push(v.note)
        continue
      }
      const p = points[i]!
      points[i] = verdict === "supported" ? { ...p, status: "covered" } : { point: p.point, status: "missing", quote: null }
    }
  }

  const covered = points.filter((p) => p.status === "covered" || p.status === "partly").map((p) => ({ point: p.point, quote: p.quote as string }))
  const missing = points.filter((p) => p.status === "missing" || p.status === "partly").map((p) => ({ point: p.point }))
  const wrong = points.filter((p) => p.status === "wrong").map((p) => ({ point: p.point, quote: p.quote as string }))
  const { score } = explainScore(points.map((p) => p.status))
  const result: ExplainResult = {
    keyPoints: points,
    covered,
    missing,
    wrong,
    followUpQuestion: normalizeFollowUp(json.followUpQuestion),
    feedback: normalizeCoachFeedback(json.feedback, {
      hasRight: covered.length > 0,
      open: missing.map((m) => m.point),
      wrongNotes: wrong.length > 0 ? (notes.length > 0 ? notes : wrong.map((w) => w.point)) : [],
    }),
    sources: citationsFor(json.sourceChunkIds, chunks),
    score,
    maxScore: 100,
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
