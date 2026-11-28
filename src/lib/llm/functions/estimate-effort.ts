import { z } from "zod"
import type { ExamFormat, KnowledgeType } from "@/lib/model"
import { EXAM_FORMATS } from "@/lib/model"
import { clampModelEffort, type Effort, type Pace } from "@/lib/plan/effort-estimate"
import { buildEnvelope, type FunctionEnvelope } from "../envelope"
import * as gateway from "../gateway"
import { composePrompt } from "../prompts"
import { createDataWrapper } from "../untrusted"
import type { GatewayError, LlmUsage } from "../types"

/**
 * F19 "Estimate effort" (spec 4.4, tier S). Input: the topic map with the
 * knowledge element counts, the formula's minutes and the learner's pace.
 * Output: minutes per topic for learn, consolidate and simulate. The plan
 * works without it (deterministic formula in `src/lib/plan/effort-estimate.ts`);
 * the model only refines the numbers, and every number it returns is clamped
 * to a band around the formula before it is used.
 * Prompt files: `prompts/F19/`.
 */

export const FUNCTION_ID = "F19" as const

/** Topics per call: keeps the answer small and the cache useful. */
export const MAX_TOPICS_PER_CALL = 30

export const estimateEffortSchema = z.object({
  topics: z
    .array(
      z.object({
        id: z.string().min(1),
        learn: z.number().min(0).max(2000),
        consolidate: z.number().min(0).max(2000),
        simulate: z.number().min(0).max(2000),
      })
    )
    .max(MAX_TOPICS_PER_CALL),
})
export type EstimateEffortModelOutput = z.infer<typeof estimateEffortSchema>

export type EffortTopicInput = {
  id: string
  title: string
  weight: number
  elements: Partial<Record<KnowledgeType, number>>
  /** Ready elements rated 1..5 (index 0..4). */
  difficulty: [number, number, number, number, number]
  /** The deterministic formula's minutes: the baseline and the clamp centre. */
  formula: Effort
  /** Minutes stored now (volume estimate or an earlier result). */
  current: Effort | null
}

export type EstimateEffortInput = {
  topics: EffortTopicInput[]
  pace: Pace
  examFormat?: ExamFormat | null
  language?: string
}

export type EstimatedEffort = {
  estimates: { id: string; effort: Effort; rejected: (keyof Effort)[] }[]
}

export type EstimateEffortOutcome =
  | { ok: true; envelope: FunctionEnvelope<EstimatedEffort>; cached: boolean }
  | { ok: false; error: GatewayError }

/** Clamps the model's answer; topics the model skipped keep the formula. */
export function toEstimates(out: EstimateEffortModelOutput, topics: readonly EffortTopicInput[]): EstimatedEffort {
  const byId = new Map(out.topics.map((t) => [t.id, t]))
  return {
    estimates: topics.map((t) => {
      const m = byId.get(t.id)
      if (!m) return { id: t.id, effort: t.formula, rejected: ["learn", "consolidate", "simulate"] as (keyof Effort)[] }
      const { effort, rejected } = clampModelEffort(
        { learn: m.learn, consolidate: m.consolidate, simulate: m.simulate },
        t.formula
      )
      return { id: t.id, effort, rejected }
    }),
  }
}

function paceBlock(p: Pace): string {
  const lines = [
    p.secondsPerReview != null && p.reviewSamples >= 20
      ? `- median seconds per review: ${Math.round(p.secondsPerReview)} (${p.reviewSamples} attempts)`
      : "- median seconds per review: unknown",
    p.doneRatio != null && p.doneDays >= 5
      ? `- share of planned minutes finished: ${Math.round(p.doneRatio * 100)} percent (${p.doneDays} days)`
      : "- share of planned minutes finished: unknown",
  ]
  return lines.join("\n")
}

export async function estimateEffort(
  input: EstimateEffortInput,
  ctx: {
    userId: string
    moduleId?: string | null
    jobId?: string | null
    onUsage?: (usage: LlmUsage, model?: string) => void | Promise<void>
  }
): Promise<EstimateEffortOutcome> {
  if (input.topics.length === 0) {
    return { ok: false, error: { kind: "invalid_output", reason: "no_topics", message: "There are no topics to estimate." } }
  }
  const topics = input.topics.slice(0, MAX_TOPICS_PER_CALL)
  const payload = topics.map((t) => ({
    id: t.id,
    title: t.title.slice(0, 120),
    weight: t.weight,
    elements: t.elements,
    difficulty: t.difficulty,
    formula: t.formula,
    current: t.current,
  }))
  const topicsJson = payload.map((p) => JSON.stringify(p)).join("\n")
  const wrapper = createDataWrapper([topicsJson])
  const composed = await composePrompt(FUNCTION_ID, {
    nonce: wrapper.nonce,
    language: input.language,
    vars: {
      exam_format: input.examFormat && EXAM_FORMATS.includes(input.examFormat) ? input.examFormat : "not declared",
      pace_block: paceBlock(input.pace),
      topic_count: topics.length,
      topics_block: wrapper.wrap("other", topicsJson),
    },
  })
  const result = await gateway.generate({
    functionId: FUNCTION_ID,
    tier: "S",
    system: composed.system,
    messages: [{ role: "user", content: composed.task }],
    schema: estimateEffortSchema,
    temperature: 0,
    maxOutputTokens: 1500,
    userId: ctx.userId,
    moduleId: ctx.moduleId,
    jobId: ctx.jobId,
    promptVersion: composed.version,
    dataNonce: wrapper.nonce,
  })
  await ctx.onUsage?.(result.usage, result.model)
  if (!result.ok) return { ok: false, error: result.error }
  if (!result.json) return { ok: false, error: { kind: "invalid_output", message: "The model returned no estimate." } }
  return {
    ok: true,
    cached: result.cached,
    envelope: buildEnvelope({
      functionId: FUNCTION_ID,
      promptVersion: composed.version,
      language: input.language ?? "und",
      result: toEstimates(result.json, topics),
      usage: result.usage,
      model: result.model,
      // No material sources: the estimate is arithmetic over numbers, not a claim about content.
      selfCheck: { grounded: true, notes: "numbers only" },
    }),
  }
}
