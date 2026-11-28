import { z } from "zod"
import type { GradingProfile } from "@/lib/grading/types"
import type { FunctionContext } from "@/lib/knowledge/types"
import type { UnitPattern } from "@/lib/model"
import { buildEnvelope, type FunctionEnvelope } from "../envelope"
import * as gateway from "../gateway"
import { composePrompt } from "../prompts"
import { createDataWrapper, wrapLearnerText } from "../untrusted"
import type { GatewayError, LlmUsage } from "../types"

/**
 * F18 "Diagnose mistakes" (spec 4.3, tier L). The recent wrong attempts of a
 * topic, aggregated, plus the topic's elements → named misconceptions grouped by
 * cause (confused concepts, missing prerequisite, calculation slip, misread
 * question), each with the affected attempts. Per 4.3 only the TOP cause
 * triggers a remedial request, and this function only describes it: it never
 * calls the generators (F07/F08). Prompt files: `prompts/F18/`.
 */

export const FUNCTION_ID = "F18" as const

export const MISTAKE_CAUSES = ["confused_concepts", "missing_prerequisite", "calculation_slip", "misread_question"] as const
export type MistakeCause = (typeof MISTAKE_CAUSES)[number]

/** Attempts handed to one diagnosis (newest first). */
export const MAX_DIAGNOSED_ATTEMPTS = 20
export const MAX_MISCONCEPTIONS = 6

export const diagnosisModelSchema = z.object({
  misconceptions: z
    .array(
      z.object({
        title: z.string().min(2).max(160),
        cause: z.enum(MISTAKE_CAUSES),
        explanation: z.string().max(600),
        attemptIds: z.array(z.string().max(20)).max(MAX_DIAGNOSED_ATTEMPTS),
        elementIds: z.array(z.string().max(20)).max(10),
        confusedWithElementId: z.string().max(20).nullable(),
        missingPrerequisiteElementId: z.string().max(20).nullable(),
        remedyFocus: z.string().max(300),
      })
    )
    .max(MAX_MISCONCEPTIONS),
})
export type DiagnosisModelOutput = z.infer<typeof diagnosisModelSchema>

export type WrongAttemptInput = {
  attemptId: string
  blockType: string
  question: string
  learnerAnswer: string
  /** What a correct answer looks like (key or rubric), short. */
  key: string
  elementIds: string[]
}

export type DiagnoseInput = {
  topicId: string
  topicTitle: string
  elements: { id: string; title: string }[]
  attempts: WrongAttemptInput[]
  profile: GradingProfile
}

export type Misconception = {
  title: string
  cause: MistakeCause
  explanation: string
  attemptIds: string[]
  elementIds: string[]
  confusedWithElementId: string | null
  missingPrerequisiteElementId: string | null
  remedyFocus: string
}

/** What the caller hands to the item generators (F07 for `questions`, F08 for `unit`). */
export type RemedialRequest = {
  kind: "unit" | "questions"
  cause: MistakeCause
  topicId: string
  elementIds: string[]
  /** What the new material should train, one sentence. */
  focus: string
  /** Suggested unit pattern; null = let the generator choose by knowledge type. */
  pattern: UnitPattern | null
}

export type DiagnosisResult = {
  topicId: string
  misconceptions: Misconception[]
  /** Wrong attempts no misconception explains. */
  undiagnosedAttemptIds: string[]
  topCause: MistakeCause | null
  /** For the top cause only (4.3). */
  remedialRequest: RemedialRequest | null
}

export type DiagnoseOutcome =
  | { ok: true; envelope: FunctionEnvelope<DiagnosisResult>; usage: LlmUsage; cached: boolean }
  | { ok: false; error: GatewayError; usage: LlmUsage }

/** Tie-break order when two causes have equally many attempts: understanding gaps before slips. */
const CAUSE_ORDER: Record<MistakeCause, number> = {
  confused_concepts: 0,
  missing_prerequisite: 1,
  misread_question: 2,
  calculation_slip: 3,
}

/** The top cause (most attempts, ties by `CAUSE_ORDER`) and the request for it. Pure. */
export function buildRemedialRequest(
  misconceptions: readonly Misconception[],
  topicId: string
): { topCause: MistakeCause | null; request: RemedialRequest | null } {
  if (misconceptions.length === 0) return { topCause: null, request: null }
  const perCause = new Map<MistakeCause, number>()
  for (const m of misconceptions) perCause.set(m.cause, (perCause.get(m.cause) ?? 0) + m.attemptIds.length)
  const topCause = [...perCause.entries()].sort((a, b) => b[1] - a[1] || CAUSE_ORDER[a[0]] - CAUSE_ORDER[b[0]])[0]![0]
  const top = misconceptions
    .filter((m) => m.cause === topCause)
    .sort((a, b) => b.attemptIds.length - a.attemptIds.length)[0]!
  const elementIds = [
    ...new Set([
      ...(topCause === "missing_prerequisite" && top.missingPrerequisiteElementId ? [top.missingPrerequisiteElementId] : []),
      ...top.elementIds,
      ...(topCause === "confused_concepts" && top.confusedWithElementId ? [top.confusedWithElementId] : []),
    ]),
  ]
  const understanding = topCause === "confused_concepts" || topCause === "missing_prerequisite"
  return {
    topCause,
    request: {
      kind: understanding ? "unit" : "questions",
      cause: topCause,
      topicId,
      elementIds,
      focus: top.remedyFocus || top.title,
      pattern: topCause === "confused_concepts" ? "compare_contrast" : null,
    },
  }
}

const clip = (s: string, n: number) => s.replace(/\s+/g, " ").trim().slice(0, n)

export async function diagnoseMistakes(input: DiagnoseInput, ctx: FunctionContext): Promise<DiagnoseOutcome> {
  const empty = (): DiagnoseOutcome => ({
    ok: true,
    cached: false,
    usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0, calls: 0 },
    envelope: buildEnvelope({
      functionId: FUNCTION_ID,
      promptVersion: "none",
      language: ctx.language ?? "",
      result: { topicId: input.topicId, misconceptions: [], undiagnosedAttemptIds: input.attempts.map((a) => a.attemptId), topCause: null, remedialRequest: null },
      usage: { inputTokens: 0, outputTokens: 0 },
      model: "none",
    }),
  })
  const attempts = input.attempts.slice(0, MAX_DIAGNOSED_ATTEMPTS)
  if (attempts.length === 0) return empty()

  const elementTag = new Map(input.elements.map((e, i) => [`K${i + 1}`, e]))
  const elementToTag = new Map(input.elements.map((e, i) => [e.id, `K${i + 1}`]))
  const attemptTag = new Map(attempts.map((a, i) => [`A${i + 1}`, a]))
  const language = ctx.language ?? input.profile.language

  const wrapper = createDataWrapper([...attempts.flatMap((a) => [a.learnerAnswer, a.question, a.key]), ...input.elements.map((e) => e.title)])
  const elementsText = input.elements.map((e, i) => `K${i + 1} "${clip(e.title, 120)}"`).join("\n")
  const blocks = attempts.map((a, i) => {
    const tags = a.elementIds.map((id) => elementToTag.get(id)).filter(Boolean).join(", ")
    const head = wrapper.wrap(
      "other",
      [`Attempt A${i + 1} (${a.blockType})`, `Elements: ${tags || "none"}`, `Question: ${clip(a.question, 500)}`, `Correct answer or rubric: ${clip(a.key, 400)}`].join("\n"),
      { label: `attempt A${i + 1}` }
    )
    return `${head}\n${wrapLearnerText(wrapper, clip(a.learnerAnswer, 600) || "(empty)", `answer of A${i + 1}`)}`
  })
  const composed = await composePrompt(FUNCTION_ID, {
    nonce: wrapper.nonce,
    language,
    vars: {
      topic_title: clip(input.topicTitle, 160),
      elements_block: wrapper.wrap("other", elementsText || "(none)", { label: "knowledge elements" }),
      attempts_block: blocks.join("\n\n"),
    },
  })
  const res = await gateway.generate({
    functionId: FUNCTION_ID,
    tier: "L",
    system: composed.system,
    messages: [{ role: "user", content: composed.task }],
    schema: diagnosisModelSchema,
    temperature: 0,
    maxOutputTokens: 2_000,
    userId: ctx.userId,
    moduleId: ctx.moduleId,
    jobId: ctx.jobId,
    promptVersion: composed.version,
    dataNonce: wrapper.nonce,
  })
  await ctx.onUsage?.(res.usage, res.model)
  if (!res.ok) return { ok: false, error: res.error, usage: res.usage }
  if (!res.json) return { ok: false, error: { kind: "invalid_output", message: "The model returned no diagnosis." }, usage: res.usage }

  // Map tags back; an attempt belongs to at most one misconception; unknown tags are dropped.
  const claimed = new Set<string>()
  const misconceptions: Misconception[] = []
  for (const m of res.json.misconceptions) {
    const attemptIds = [...new Set(m.attemptIds)]
      .filter((t) => attemptTag.has(t) && !claimed.has(t))
      .map((t) => {
        claimed.add(t)
        return attemptTag.get(t)!.attemptId
      })
    if (attemptIds.length === 0) continue
    const real = (tag: string | null) => (tag && elementTag.has(tag) ? elementTag.get(tag)!.id : null)
    misconceptions.push({
      title: clip(m.title, 160),
      cause: m.cause,
      explanation: clip(m.explanation, 600),
      attemptIds,
      elementIds: [...new Set(m.elementIds.map((t) => real(t)).filter((x): x is string => x !== null))],
      confusedWithElementId: m.cause === "confused_concepts" ? real(m.confusedWithElementId) : null,
      missingPrerequisiteElementId: m.cause === "missing_prerequisite" ? real(m.missingPrerequisiteElementId) : null,
      remedyFocus: clip(m.remedyFocus, 300),
    })
  }
  const explained = new Set(misconceptions.flatMap((m) => m.attemptIds))
  const { topCause, request } = buildRemedialRequest(misconceptions, input.topicId)
  const result: DiagnosisResult = {
    topicId: input.topicId,
    misconceptions,
    undiagnosedAttemptIds: attempts.map((a) => a.attemptId).filter((id) => !explained.has(id)),
    topCause,
    remedialRequest: request,
  }
  return {
    ok: true,
    cached: res.cached,
    usage: res.usage,
    envelope: buildEnvelope({
      functionId: FUNCTION_ID,
      promptVersion: composed.version,
      language: language ?? "",
      result,
      selfCheck: { grounded: true },
      usage: res.usage,
      model: res.model,
    }),
  }
}
