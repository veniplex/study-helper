import { z } from "zod"
import {
  EXAM_FORMATS,
  KNOWLEDGE_TYPES,
  NOTATIONS,
  TERMINOLOGY_STRICTNESS,
  type CourseProfile,
  type ExamFormat,
  type KnowledgeType,
} from "@/lib/model"
import { fitChunks } from "../context"
import { buildEnvelope, type EnvelopeSource, type FunctionEnvelope } from "../envelope"
import * as gateway from "../gateway"
import { composePrompt } from "../prompts"
import {
  createDataWrapper,
  wrapChunks,
  wrapLearnerText,
  type ChunkLike,
} from "../untrusted"
import type { GatewayError, LlmUsage } from "../types"

/**
 * F04 "Detect course profile" (spec 4.1, tier S). Input: a sample of chunks plus
 * learner settings. Output: the `CourseProfile` of `src/lib/model` plus the
 * detected material language. Prompt files: `prompts/F04/`.
 */

export const FUNCTION_ID = "F04" as const

/** Shape the model must produce. All eight mix keys are required (0 = absent) so strict schema modes accept it. */
export const detectCourseProfileSchema = z.object({
  knowledgeMix: z.object(
    Object.fromEntries(KNOWLEDGE_TYPES.map((t) => [t, z.number().min(0).max(1)])) as Record<
      KnowledgeType,
      z.ZodNumber
    >
  ),
  notations: z.array(z.enum(NOTATIONS)).max(NOTATIONS.length),
  answerConventions: z.string().max(400),
  terminologyStrictness: z.enum(TERMINOLOGY_STRICTNESS),
  language: z.string().min(2).max(12),
})
export type DetectCourseProfileModelOutput = z.infer<typeof detectCourseProfileSchema>

export type DetectCourseProfileInput = {
  chunks: (ChunkLike & { id: string })[]
  learner?: {
    /** Declared exam format, if the learner set one. */
    examFormat?: ExamFormat
    /** Output language override (ISO code); default: language of the material. */
    language?: string
    /** Free-form learner notes about the course (untrusted text). */
    notes?: string
  }
  /** The current profile: keys the learner edited by hand are never overwritten. */
  existing?: CourseProfile
}

export type DetectedCourseProfile = { profile: CourseProfile; language: string }

export type DetectCourseProfileOutcome =
  | { ok: true; envelope: FunctionEnvelope<DetectedCourseProfile>; cached: boolean }
  | { ok: false; error: GatewayError }

const MAX_SAMPLE_CHUNKS = 30
const MAX_CHUNK_CHARS = 1500
const RESERVE_TOKENS = 3000

/** Normalises the model's mix (drops zeros, scales to sum 1) and applies learner edits. */
export function toCourseProfile(
  out: DetectCourseProfileModelOutput,
  existing: CourseProfile | undefined,
  now: Date
): CourseProfile {
  const nonZero = KNOWLEDGE_TYPES.filter((t) => out.knowledgeMix[t] > 0)
  const total = nonZero.reduce((sum, t) => sum + out.knowledgeMix[t], 0)
  const knowledgeMix: Partial<Record<KnowledgeType, number>> = {}
  if (total > 0) {
    for (const t of nonZero) knowledgeMix[t] = Math.round((out.knowledgeMix[t] / total) * 100) / 100
  }
  const detected: CourseProfile = {
    knowledgeMix,
    notations: [...new Set(out.notations)],
    ...(out.answerConventions.trim() ? { answerConventions: out.answerConventions.trim() } : {}),
    terminologyStrictness: out.terminologyStrictness,
    detectedAt: now.toISOString(),
  }
  const edited = existing?.userEdited ?? []
  if (!existing || edited.length === 0) return detected
  const merged: Record<string, unknown> = { ...detected }
  for (const key of edited) {
    if (key in existing) merged[key] = (existing as Record<string, unknown>)[key]
    else delete merged[key]
  }
  merged.userEdited = edited
  return merged as CourseProfile
}

export async function detectCourseProfile(
  input: DetectCourseProfileInput,
  ctx: {
    userId: string
    moduleId?: string | null
    jobId?: string | null
    now?: Date
    /** Called after the model call (also a failed one) so a job can book the tokens. */
    onUsage?: (usage: LlmUsage, model?: string) => void | Promise<void>
  }
): Promise<DetectCourseProfileOutcome> {
  if (input.chunks.length === 0) {
    return {
      ok: false,
      error: { kind: "invalid_output", reason: "no_material", message: "There is no material to analyse yet." },
    }
  }

  const caps = await gateway.capabilities("S", ctx.userId)
  const sample = fitChunks(
    input.chunks.slice(0, MAX_SAMPLE_CHUNKS).map((c) => ({ ...c, text: c.text.slice(0, MAX_CHUNK_CHARS) })),
    { contextTokens: caps.contextTokens || 8192, reserveTokens: RESERVE_TOKENS }
  ).chunks

  const notes = input.learner?.notes?.trim() ?? ""
  const wrapper = createDataWrapper([...sample.map((c) => c.text), notes])
  const composed = await composePrompt(FUNCTION_ID, {
    nonce: wrapper.nonce,
    language: input.learner?.language,
    vars: {
      exam_format: input.learner?.examFormat && EXAM_FORMATS.includes(input.learner.examFormat) ? input.learner.examFormat : "not declared",
      declared_language: input.learner?.language ?? "not declared (use the material's language)",
      chunk_count: sample.length,
      chunks_block: wrapChunks(wrapper, sample),
      notes_block: notes ? wrapLearnerText(wrapper, notes, "course notes") : "(none)",
    },
  })

  const result = await gateway.generate({
    functionId: FUNCTION_ID,
    tier: "S",
    system: composed.system,
    messages: [{ role: "user", content: composed.task }],
    schema: detectCourseProfileSchema,
    temperature: 0,
    maxOutputTokens: 800,
    userId: ctx.userId,
    moduleId: ctx.moduleId,
    jobId: ctx.jobId,
    promptVersion: composed.version,
    dataNonce: wrapper.nonce,
  })
  await ctx.onUsage?.(result.usage, result.model)
  if (!result.ok) return { ok: false, error: result.error }
  if (!result.json) {
    return { ok: false, error: { kind: "invalid_output", message: "The model returned no profile." } }
  }

  const profile = toCourseProfile(result.json, input.existing, ctx.now ?? new Date())
  const sources: EnvelopeSource[] = sample.map((c) => ({
    chunk_id: c.id,
    ...(c.materialId ? { material_id: c.materialId } : {}),
    ...(c.locator ? { locator: c.locator } : {}),
  }))
  return {
    ok: true,
    cached: result.cached,
    envelope: buildEnvelope({
      functionId: FUNCTION_ID,
      promptVersion: composed.version,
      language: result.json.language,
      result: { profile, language: result.json.language },
      sources,
      usage: result.usage,
      model: result.model,
    }),
  }
}
