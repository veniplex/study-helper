import { z } from "zod"
import { CRITERION_STATUSES, type Grader, type GradingResult } from "@/lib/model"
import { detectTrivialAnswer, type TrivialReason } from "@/lib/grading/trivial"
import { citationsFor, normalizeFeedback } from "@/lib/grading/postprocess"
import { postProcessCriteria } from "@/lib/grading/postprocess"
import type {
  GradingChunk,
  GradingProfile,
  RawCriterion,
  RubricCriterionInput,
  RubricView,
  SelfGradeReason,
} from "@/lib/grading/types"
import { checkBudgets } from "../budget"
import { gradingCacheKey } from "../cache"
import { buildEnvelope, type FunctionEnvelope } from "../envelope"
import * as gateway from "../gateway"
import { composePrompt, loadPrompt } from "../prompts"
import { inSmallModelMode, resolveTierModel } from "../tiers"
import { createDataWrapper, wrapChunks, wrapLearnerText } from "../untrusted"
import { addUsage, EMPTY_USAGE, type GatewayError, type LlmUsage } from "../types"
import { gatewayGroundingChecker, type GroundingChecker } from "./check-grounding"

/**
 * F13 "Grade open answer" (spec 4.3, 7.3; tier L, temperature 0). Prompt files:
 * `prompts/F13/`.
 *
 * The model proposes a status and a quote per rubric criterion; everything
 * that becomes a score is decided here in code (`postProcessCriteria`):
 * quotes are verified against the answer (fabricated evidence downgrades the
 * criterion and triggers ONE retry), points are re-derived from the rubric,
 * criteria whose content contradicts the sources never earn points (the
 * grounding check of `_checks/grounding` over the quoted evidence), and the
 * result is cached by hash of rubric and answer.
 *
 * Outcomes are typed: `graded`, or `self_grade` (the learner grades against
 * the rubric) when the model is unavailable, over budget, absent (small-model
 * mode, 8.3), its output unusable, or its confidence below 0.6.
 */

export const FUNCTION_ID = "F13" as const

/** Below this the AI score is not presented as final (7.3). */
export const SELF_GRADE_CONFIDENCE = 0.6
/** Longest answer sent to the model (block `max_chars` is at most 5000). */
export const MAX_ANSWER_CHARS = 6_000
const MAX_CHUNKS = 6
const MAX_CHUNK_CHARS = 1_500

export const gradeModelSchema = z.object({
  criteria: z
    .array(
      z.object({
        id: z.string().max(80),
        status: z.enum(CRITERION_STATUSES),
        points: z.number().min(0).max(20),
        evidence: z.string().max(700).nullable(),
        contradictsSources: z.boolean(),
      })
    )
    .max(24),
  feedback: z.object({
    right: z.string().max(1200).nullable(),
    missing: z.string().max(1200).nullable(),
    wrong: z.string().max(1200).nullable(),
  }),
  sourceChunkIds: z.array(z.string().max(80)).max(8),
  confidence: z.number().min(0).max(1),
})
export type GradeModelOutput = z.infer<typeof gradeModelSchema>

// ---- Capability --------------------------------------------------------------------

export type GradingCapability =
  | { mode: "ai" }
  | { mode: "self_grade"; reason: "small_model" | "unavailable" | "budget_exceeded"; error?: GatewayError }

/**
 * Whether open answers can be graded by a model right now. The UI asks this
 * before calling F13 (small-model mode, 8.3: the rubric is shown for
 * self-grading; also no model configured, or the budget used up).
 */
export async function getGradingCapability(userId: string): Promise<GradingCapability> {
  if (await inSmallModelMode()) return { mode: "self_grade", reason: "small_model" }
  const availability = await gateway.functionAvailability(FUNCTION_ID, userId)
  if (!availability.available) return { mode: "self_grade", reason: "unavailable", error: availability.error }
  const budget = await checkBudgets({ userId })
  if (budget) return { mode: "self_grade", reason: "budget_exceeded", error: budget }
  return { mode: "ai" }
}

// ---- Input and outcome ---------------------------------------------------------------

export type GradeOpenAnswerInput = {
  blockId: string
  blockType: string
  /** The question shown to the learner. */
  prompt: string
  rubric: RubricCriterionInput[]
  answer: string
  chunks: GradingChunk[]
  profile: GradingProfile
  /** `code_answer`: the language and the test cases (checked by tracing, never executed). */
  code?: { language: string; tests?: { input: string; expected: string }[] }
}

export type StoredGrading = {
  result: GradingResult
  grader: Grader
  model: string | null
  promptVersion: string | null
}

export type GradeContext = {
  userId: string
  moduleId?: string | null
  jobId?: string | null
  onUsage?: (usage: LlmUsage, model?: string) => void | Promise<void>
  /** Output language override; default: the course profile's. */
  language?: string
  /** Looks up an earlier grading of the same rubric+answer by cache key (the DB lookup). */
  lookupCache?: (key: string) => Promise<StoredGrading | null>
  /** Skip the cache (re-grade on request). */
  force?: boolean
  /** Result of `getGradingCapability` when the caller already asked. */
  capability?: GradingCapability
  /** Grounding check; default: the gateway checker. */
  checker?: GroundingChecker
  /** Aborts the model call (the caller's inline deadline). */
  signal?: AbortSignal
}

export type GradeReference = {
  result: GradingResult
  cacheKey: string | null
  model: string | null
  promptVersion: string | null
}

export type GradeOutcome =
  | {
      kind: "graded"
      grader: Extract<Grader, "ai" | "rule">
      result: GradingResult
      cacheKey: string | null
      model: string | null
      promptVersion: string | null
      cached: boolean
      /** The first answer quoted evidence that is not in the learner's answer; one retry was made. */
      retried: boolean
      /** Set for answers graded without a model call. */
      trivial?: TrivialReason
      usage: LlmUsage
      envelope: FunctionEnvelope<GradingResult>
    }
  | {
      kind: "self_grade"
      reason: SelfGradeReason
      rubric: RubricView[]
      maxScore: number
      /** The AI grading as a reference (low confidence); never final. */
      reference?: GradeReference
      error?: GatewayError
      usage: LlmUsage
    }

const rubricView = (rubric: readonly RubricCriterionInput[]): RubricView[] =>
  rubric.map((c) => ({ id: c.id, text: c.text, points: c.points }))
const total = (rubric: readonly RubricCriterionInput[]) => rubric.reduce((s, c) => s + c.points, 0)

function selfGrade(
  reason: SelfGradeReason,
  rubric: readonly RubricCriterionInput[],
  extra: { usage?: LlmUsage; error?: GatewayError; reference?: GradeReference } = {}
): GradeOutcome {
  return {
    kind: "self_grade",
    reason,
    rubric: rubricView(rubric),
    maxScore: total(rubric),
    usage: extra.usage ?? EMPTY_USAGE,
    ...(extra.error ? { error: extra.error } : {}),
    ...(extra.reference ? { reference: extra.reference } : {}),
  }
}

const reasonForError = (error: GatewayError): SelfGradeReason =>
  error.kind === "budget_exceeded"
    ? "budget_exceeded"
    : error.kind === "invalid_output" || error.kind === "refused"
      ? "invalid_output"
      : "unavailable"

function envelopeOf(
  result: GradingResult,
  promptVersion: string,
  language: string | undefined,
  usage: LlmUsage,
  model: string
): FunctionEnvelope<GradingResult> {
  return buildEnvelope({
    functionId: FUNCTION_ID,
    promptVersion,
    language: language ?? "",
    result,
    sources: result.sources.map((s) => ({ chunk_id: s.chunkId, material_id: s.materialId, ...(s.locator ? { locator: s.locator.label } : {}) })),
    usage,
    model,
  })
}

/** A grading made in code: every criterion missing. */
function ruleGrading(input: GradeOpenAnswerInput, reason: TrivialReason): GradeOutcome {
  const criteria = input.rubric.map((c) => ({ id: c.id, status: "missing" as const, points: 0, evidence: null }))
  const result: GradingResult = {
    blockId: input.blockId,
    score: 0,
    maxScore: total(input.rubric),
    criteria,
    feedback: normalizeFeedback(undefined, criteria, input.rubric),
    sources: citationsFor([], input.chunks, input.rubric.flatMap((c) => c.sources ?? [])),
    confidence: 1,
  }
  return {
    kind: "graded",
    grader: "rule",
    result,
    cacheKey: null,
    model: null,
    promptVersion: null,
    cached: false,
    retried: false,
    trivial: reason,
    usage: EMPTY_USAGE,
    envelope: envelopeOf(result, "rule", undefined, EMPTY_USAGE, "rule"),
  }
}

function questionText(input: GradeOpenAnswerInput): string {
  const lines = [`Question: ${input.prompt.trim()}`, "", "Rubric:"]
  for (const c of input.rubric) lines.push(`- ${c.id} (${c.points} point${c.points === 1 ? "" : "s"}): ${c.text.trim()}`)
  if (input.code) {
    lines.push("", `Language: ${input.code.language}`)
    if (input.code.tests?.length) {
      lines.push("Test cases (check by tracing the code, do not execute):")
      for (const t of input.code.tests) lines.push(`- input: ${t.input} -> expected: ${t.expected}`)
    }
  }
  return lines.join("\n")
}

const retryNote = (ids: string[]) =>
  `Note: in your previous answer the quoted evidence for the criteria ${ids.join(", ")} did not occur literally in the learner's answer. Quote only words that appear in the answer exactly as written, or mark the criterion as missing.`

/**
 * Grades one open answer. Never throws for model failures: they become a
 * `self_grade` outcome. Does not write to the database (the caller stores the
 * grading with `applyGrading` and the returned `cacheKey`).
 */
export async function gradeOpenAnswer(input: GradeOpenAnswerInput, ctx: GradeContext): Promise<GradeOutcome> {
  const answer = input.answer.slice(0, MAX_ANSWER_CHARS)
  const trivial = detectTrivialAnswer(answer, input.prompt)
  if (trivial) return ruleGrading(input, trivial)

  const capability = ctx.capability ?? (await getGradingCapability(ctx.userId))
  if (capability.mode === "self_grade") return selfGrade(capability.reason, input.rubric, { error: capability.error })
  const resolved = await resolveTierModel("L", ctx.userId)
  if (!resolved) {
    return selfGrade("unavailable", input.rubric, {
      error: { kind: "unavailable", message: "No AI model is configured.", reason: "no_model" },
    })
  }

  const language = ctx.language ?? input.profile.language
  const chunks = input.chunks.slice(0, MAX_CHUNKS).map((c) => ({ ...c, text: c.text.slice(0, MAX_CHUNK_CHARS) }))
  const prompt = await loadPrompt(FUNCTION_ID)
  const promptVersion = `${FUNCTION_ID}@${prompt.version}`
  const cacheKey = gradingCacheKey({
    functionId: FUNCTION_ID,
    promptVersion: prompt.version,
    model: resolved.ref,
    rubric: input.rubric.map((c) => ({ id: c.id, text: c.text, points: c.points })),
    answer,
    extra: {
      prompt: input.prompt,
      blockType: input.blockType,
      strictness: input.profile.terminologyStrictness,
      conventions: input.profile.answerConventions ?? "",
      language: language ?? "",
      chunks: chunks.map((c) => c.id).sort(),
      code: input.code ?? null,
    },
  })

  const finalize = (
    result: GradingResult,
    meta: { cached: boolean; retried: boolean; usage: LlmUsage; model: string; unreliable?: boolean }
  ): GradeOutcome => {
    const reference: GradeReference = { result, cacheKey, model: meta.model, promptVersion }
    if (result.confidence < SELF_GRADE_CONFIDENCE) {
      return selfGrade(meta.unreliable ? "unreliable_evidence" : "low_confidence", input.rubric, { usage: meta.usage, reference })
    }
    return {
      kind: "graded",
      grader: "ai",
      result,
      cacheKey,
      model: meta.model,
      promptVersion,
      cached: meta.cached,
      retried: meta.retried,
      usage: meta.usage,
      envelope: envelopeOf(result, prompt.version, language, meta.usage, meta.model),
    }
  }

  // Same rubric + same answer → the stored grading, no model call (7.3).
  if (!ctx.force && ctx.lookupCache) {
    const hit = await ctx.lookupCache(cacheKey)
    if (hit && hit.grader === "ai") {
      return finalize(
        { ...hit.result, blockId: input.blockId },
        { cached: true, retried: false, usage: EMPTY_USAGE, model: hit.model ?? resolved.ref }
      )
    }
  }

  let usage = EMPTY_USAGE
  const call = async (note: string): Promise<{ ok: true; json: GradeModelOutput; model: string } | { ok: false; error: GatewayError }> => {
    const wrapper = createDataWrapper([
      answer,
      input.prompt,
      ...input.rubric.map((c) => c.text),
      ...chunks.map((c) => c.text),
    ])
    const composed = await composePrompt(FUNCTION_ID, {
      nonce: wrapper.nonce,
      language,
      vars: {
        block_type: input.blockType,
        strictness: input.profile.terminologyStrictness,
        answer_conventions: input.profile.answerConventions?.trim() || "none",
        question_block: wrapper.wrap("other", questionText(input), { label: "question and rubric" }),
        chunks_block: chunks.length
          ? wrapChunks(wrapper, chunks.map((c) => ({ ...c, locator: c.locator?.label, headingPath: c.heading })))
          : "(no source excerpts available)",
        answer_block: wrapLearnerText(wrapper, answer, "answer"),
        retry_note: note,
      },
    })
    const res = await gateway.generate({
      functionId: FUNCTION_ID,
      tier: "L",
      system: composed.system,
      messages: [{ role: "user", content: composed.task }],
      schema: gradeModelSchema,
      temperature: 0,
      maxOutputTokens: 1_600,
      // Our own cache (grading.cache_key) is the authority; the gateway's would also
      // replay a fabricated first answer into the retry.
      cache: "off",
      userId: ctx.userId,
      moduleId: ctx.moduleId,
      jobId: ctx.jobId,
      promptVersion: composed.version,
      dataNonce: wrapper.nonce,
      signal: ctx.signal,
    })
    usage = addUsage(usage, res.usage)
    await ctx.onUsage?.(res.usage, res.model)
    if (!res.ok) return { ok: false, error: res.error }
    if (!res.json) return { ok: false, error: { kind: "invalid_output", message: "The model returned no grading." } }
    return { ok: true, json: res.json, model: res.model }
  }
  const raw = (json: GradeModelOutput): RawCriterion[] => json.criteria

  const first = await call("")
  if (!first.ok) return selfGrade(reasonForError(first.error), input.rubric, { usage, error: first.error })
  let json = first.json
  let model = first.model
  let processed = postProcessCriteria(raw(json), input.rubric, answer)
  let retried = false
  let unreliable = false
  if (processed.fabricated.length > 0) {
    // Fabricated evidence: downgraded to missing above; one retry (7.3).
    retried = true
    const second = await call(retryNote(processed.fabricated))
    if (!second.ok) return selfGrade(reasonForError(second.error), input.rubric, { usage, error: second.error })
    json = second.json
    model = second.model
    processed = postProcessCriteria(raw(json), input.rubric, answer)
    unreliable = processed.fabricated.length > 0
  }

  // Content that contradicts the sources never earns points: model flag (in postProcess) plus the grounding check of the quotes.
  const contradicted = new Set<string>()
  const notes: string[] = []
  const credited = processed.criteria.filter((c) => c.status !== "missing" && c.evidence)
  if (credited.length > 0 && chunks.length > 0) {
    const checker = ctx.checker ?? gatewayGroundingChecker
    const check = await checker.check(
      credited.map((c) => {
        const cited = new Set(input.rubric.find((r) => r.id === c.id)?.sources?.map((s) => s.chunk_id) ?? [])
        const own = chunks.filter((k) => cited.has(k.id))
        const use = (own.length > 0 ? own : chunks).slice(0, 4)
        return {
          id: c.id,
          statement: c.evidence as string,
          chunks: use.map((k) => ({ id: k.id, text: k.text, locator: k.locator?.label })),
        }
      }),
      { userId: ctx.userId, moduleId: ctx.moduleId, jobId: ctx.jobId, onUsage: ctx.onUsage, language }
    )
    usage = addUsage(usage, check.usage)
    if (!check.ok) {
      // The check could not run (budget): no verified score. Offer the rubric, keep the AI result as a reference.
      const provisional = buildResult(input, json, processed, answer, chunks, notes, retried, unreliable)
      return selfGrade("budget_exceeded", input.rubric, {
        usage,
        error: check.error,
        reference: { result: provisional, cacheKey, model, promptVersion },
      })
    }
    for (const v of check.verdicts) {
      if (v.verdict === "contradicted") {
        contradicted.add(v.id)
        if (v.note) notes.push(v.note)
      }
    }
  }
  if (contradicted.size > 0) processed = postProcessCriteria(raw(json), input.rubric, answer, { contradicted })
  const result = buildResult(input, json, processed, answer, chunks, notes, retried, unreliable)
  return finalize(result, { cached: false, retried, usage, model, unreliable })
}

function buildResult(
  input: GradeOpenAnswerInput,
  json: GradeModelOutput,
  processed: ReturnType<typeof postProcessCriteria>,
  _answer: string,
  chunks: GradingChunk[],
  notes: string[],
  _retried: boolean,
  unreliable: boolean
): GradingResult {
  const open = new Set(processed.criteria.filter((c) => c.status !== "met").map((c) => c.id))
  const fallback = input.rubric.filter((r) => open.has(r.id)).flatMap((r) => r.sources ?? [])
  const confidence = Math.min(1, Math.max(0, json.confidence))
  return {
    blockId: input.blockId,
    score: processed.score,
    maxScore: processed.maxScore,
    criteria: processed.criteria,
    feedback: normalizeFeedback(json.feedback, processed.criteria, input.rubric, notes),
    sources: citationsFor(json.sourceChunkIds, chunks, fallback),
    // Evidence that stays fabricated after the retry makes the whole grading unreliable.
    confidence: unreliable ? Math.min(confidence, 0.5) : confidence,
  }
}
