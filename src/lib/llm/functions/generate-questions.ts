import { z } from "zod"
import type { CognitiveLevel, CourseProfile, KnowledgeType } from "@/lib/model"
import type { FunctionContext, PromptChunk } from "@/lib/knowledge/types"
import { formsBlock, type ItemBlockType } from "@/lib/items/forms"
import { finalizeQuestionBlock } from "@/lib/items/question-checks"
import { lufSource, repairMessages, resolveCitedChunks, settingsBlock, tagChunks, type ExamInfo } from "@/lib/items/prompt-helpers"
import type { LufSource } from "@/lib/luf"
import { buildEnvelope, type FunctionEnvelope } from "../envelope"
import * as gateway from "../gateway"
import { composePrompt } from "../prompts"
import { createDataWrapper, wrapChunks } from "../untrusted"
import { addUsage, EMPTY_USAGE, type GatewayError, type LlmMessage, type LlmUsage } from "../types"

/**
 * F07 "Generate questions" (spec 4.2, tier L). Input: question slots (element,
 * level, allowed forms) decided in code, the elements, their chunks, the
 * sibling elements of the topic (distractor material), the course profile and
 * the exam's format and styles. Output: one LUF block per slot, with an answer
 * key or rubric. Prompt files: `prompts/F07/`.
 *
 * Like F06 this produces CANDIDATES: the block is finalised in code (id,
 * `scored`, level, knowledge element, sources) but not validated; the pipeline
 * in `src/lib/items/` does stages 1 to 6. The run carries a `repair` closure
 * for the one repair round.
 */

export const FUNCTION_ID = "F07" as const

export const questionsModelSchema = z.object({
  questions: z
    .array(
      z.object({
        slot: z.string().max(20),
        block: z.record(z.string(), z.unknown()),
        explanation: z.string().max(1200).optional(),
        sources: z.array(z.string().max(20)).max(6),
      })
    )
    .max(40),
})
export type QuestionsModelOutput = z.infer<typeof questionsModelSchema>

export type QuestionSlotInput = {
  key: string
  elementId: string
  level: CognitiveLevel
  forms: ItemBlockType[]
}

export type QuestionElementInput = {
  id: string
  type: KnowledgeType
  title: string
  statement: string
  chunkIds: string[]
}

export type GenerateQuestionsInput = {
  topic: { title: string }
  slots: QuestionSlotInput[]
  elements: QuestionElementInput[]
  /** Other elements of the topic: material for wrong options. */
  siblings: { title: string; statement: string }[]
  chunks: PromptChunk[]
  profile?: CourseProfile | null
  exam?: ExamInfo | null
  bypassCache?: boolean
}

export type CandidateQuestion = {
  slotKey: string
  elementId: string
  level: CognitiveLevel
  forms: ItemBlockType[]
  /** The finalised block, not yet validated. */
  block: unknown
  explanation: string
  sourceChunkIds: string[]
  citedFallback: boolean
}

export type QuestionFailure = { candidate: CandidateQuestion; issues: string[] }

export type QuestionsRun = {
  candidates: CandidateQuestion[]
  /** Entries dropped before validation (unknown slot, a slot answered twice). Slots the model skipped are simply missing. */
  dropped: { reason: "unknown_slot" | "duplicate_slot"; slot: string }[]
  repair(failures: QuestionFailure[]): Promise<{ ok: true; candidates: CandidateQuestion[]; usage: LlmUsage } | { ok: false; error: GatewayError; usage: LlmUsage }>
}

export type GenerateQuestionsOutcome =
  | { ok: true; envelope: FunctionEnvelope<{ candidates: CandidateQuestion[]; dropped: QuestionsRun["dropped"] }>; run: QuestionsRun; usage: LlmUsage }
  | { ok: false; error: GatewayError; usage: LlmUsage }

const MAX_OUTPUT_TOKENS = 6_000

export async function generateQuestions(input: GenerateQuestionsInput, ctx: FunctionContext): Promise<GenerateQuestionsOutcome> {
  if (input.slots.length === 0 || input.chunks.length === 0) {
    return { ok: false, error: { kind: "invalid_output", reason: "no_material", message: "There are no slots or chunks to write questions from." }, usage: EMPTY_USAGE }
  }
  const { tagged, byTag, tagOf } = tagChunks(input.chunks)
  const elements = new Map(input.elements.map((e) => [e.id, e]))
  const elementTag = new Map(input.elements.map((e, i) => [e.id, `E${i + 1}`]))
  const slotByKey = new Map(input.slots.map((s) => [s.key, s]))

  const slotsText = input.slots
    .map((s) => `${s.key}: element ${elementTag.get(s.elementId) ?? "?"}, level ${s.level}, forms allowed: ${s.forms.join(", ")}`)
    .join("\n")
  const elementsText = input.elements
    .map((e) => `${elementTag.get(e.id)} [${e.type}] "${e.title.replace(/\s+/g, " ").slice(0, 200)}": ${e.statement.replace(/\s+/g, " ").slice(0, 1200)} (excerpts: ${e.chunkIds.map((id) => tagOf.get(id)).filter(Boolean).join(", ")})`)
    .join("\n")
  const siblingsText =
    input.siblings
      .slice(0, 30)
      .map((s) => `- ${s.title.replace(/\s+/g, " ").slice(0, 160)}: ${s.statement.replace(/\s+/g, " ").slice(0, 300)}`)
      .join("\n") || ""
  const wrapper = createDataWrapper([...tagged.map((t) => t.chunk.text), elementsText, siblingsText, input.topic.title])
  const composed = await composePrompt(FUNCTION_ID, {
    nonce: wrapper.nonce,
    language: ctx.language,
    vars: {
      topic_title: input.topic.title.replace(/\s+/g, " ").slice(0, 200),
      profile_block: settingsBlock(input.profile, input.exam),
      slot_count: input.slots.length,
      slots_block: slotsText,
      forms_block: formsBlock(input.slots.flatMap((s) => s.forms)),
      elements_block: wrapper.wrap("other", elementsText, { label: "elements" }),
      siblings_block: siblingsText ? wrapper.wrap("other", siblingsText, { label: "other elements" }) : "(none)",
      chunk_count: tagged.length,
      chunks_block: wrapChunks(
        wrapper,
        tagged.map((t) => ({
          id: t.tag,
          text: t.chunk.text,
          materialId: t.chunk.materialName,
          locator: t.chunk.locator?.label,
          headingPath: t.chunk.headingPath?.join(" > "),
        }))
      ),
    },
  })

  const call = async (messages: LlmMessage[]) => {
    const result = await gateway.generate({
      functionId: FUNCTION_ID,
      tier: "L",
      system: composed.system,
      messages,
      schema: questionsModelSchema,
      temperature: 0,
      maxOutputTokens: MAX_OUTPUT_TOKENS,
      userId: ctx.userId,
      moduleId: ctx.moduleId,
      jobId: ctx.jobId,
      promptVersion: `${FUNCTION_ID}@${composed.version}`,
      dataNonce: wrapper.nonce,
      ...(input.bypassCache ? { cache: "bypass" as const } : {}),
    })
    await ctx.onUsage?.(result.usage, result.model)
    return result
  }

  const toCandidates = (raw: QuestionsModelOutput["questions"], only?: ReadonlySet<string>) => {
    const candidates: CandidateQuestion[] = []
    const dropped: QuestionsRun["dropped"] = []
    const seen = new Set<string>()
    for (const q of raw) {
      const slot = slotByKey.get(q.slot.trim())
      if (!slot || (only && !only.has(slot.key))) {
        dropped.push({ reason: "unknown_slot", slot: q.slot })
        continue
      }
      if (seen.has(slot.key)) {
        dropped.push({ reason: "duplicate_slot", slot: q.slot })
        continue
      }
      seen.add(slot.key)
      const el = elements.get(slot.elementId)!
      const cited = resolveCitedChunks(q.sources, byTag, new Set(el.chunkIds))
      const sources: LufSource[] = cited.chunkIds.map((id) => lufSource(input.chunks.find((c) => c.id === id)!))
      const tagToSource = new Map<string, LufSource>()
      for (const t of tagged) if (el.chunkIds.includes(t.chunk.id)) tagToSource.set(t.tag, lufSource(t.chunk))
      candidates.push({
        slotKey: slot.key,
        elementId: slot.elementId,
        level: slot.level,
        forms: slot.forms,
        block: finalizeQuestionBlock(q.block, { elementId: slot.elementId, level: slot.level, sources, tagToSource }),
        explanation: (q.explanation ?? "").trim(),
        sourceChunkIds: cited.chunkIds,
        citedFallback: cited.fallback,
      })
    }
    return { candidates, dropped }
  }

  const first = await call([{ role: "user", content: composed.task }])
  const usage = addUsage(EMPTY_USAGE, first.usage)
  if (!first.ok) return { ok: false, error: first.error, usage }
  if (!first.json) return { ok: false, error: { kind: "invalid_output", message: "The model returned no questions." }, usage }
  const firstJson = first.json
  const { candidates, dropped } = toCandidates(firstJson.questions)

  const run: QuestionsRun = {
    candidates,
    dropped,
    async repair(failures) {
      if (failures.length === 0) return { ok: true, candidates: [], usage: EMPTY_USAGE }
      const lines = failures.map((f) => `${f.candidate.slotKey} (forms allowed: ${f.candidate.forms.join(", ")}): ${f.issues.join("; ")}`)
      const res = await call(repairMessages(composed.task, firstJson, lines, '{"questions": [{"slot": "S1", ...}]}'))
      if (!res.ok) return { ok: false, error: res.error, usage: res.usage }
      const fixed = toCandidates(res.json?.questions ?? [], new Set(failures.map((f) => f.candidate.slotKey))).candidates
      return { ok: true, candidates: fixed, usage: res.usage }
    },
  }
  const sources = [...new Map(candidates.flatMap((c) => c.sourceChunkIds).map((id) => [id, { chunk_id: id }])).values()]
  return {
    ok: true,
    usage,
    run,
    envelope: buildEnvelope({
      functionId: FUNCTION_ID,
      promptVersion: composed.version,
      language: ctx.language ?? "",
      result: { candidates, dropped },
      sources,
      selfCheck: { grounded: candidates.every((c) => c.sourceChunkIds.length > 0), notes: "candidates only; validators run in the item pipeline" },
      usage,
      model: first.model,
    }),
  }
}
