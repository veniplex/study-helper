import { z } from "zod"
import type { CognitiveLevel, CourseProfile, ItemKind, KnowledgeType } from "@/lib/model"
import type { LufSource } from "@/lib/luf"
import type { FunctionContext, PromptChunk } from "@/lib/knowledge/types"
import { formsBlock, type ItemBlockType } from "@/lib/items/forms"
import { finalizeQuestionBlock } from "@/lib/items/question-checks"
import { lufSource, repairMessages, resolveCitedChunks, tagChunks } from "@/lib/items/prompt-helpers"
import { buildEnvelope, type FunctionEnvelope } from "../envelope"
import * as gateway from "../gateway"
import { composePrompt } from "../prompts"
import { createDataWrapper, wrapChunks } from "../untrusted"
import { addUsage, EMPTY_USAGE, type GatewayError, type LlmMessage, type LlmUsage } from "../types"
import { blockJsonForPrompt, itemText } from "./item-helpers-functions"

/**
 * F12 "Adapt item" (spec 4.2, tier S): simpler, harder, another language or a
 * new variant of ONE item, as a new item linked to the original. Like F06/F07 it
 * returns a candidate that must go through the same validation pipeline; the
 * `repair` closure is its one repair round. Prompt files: `prompts/F12/`.
 */

export const FUNCTION_ID = "F12" as const

export const ADAPT_INSTRUCTIONS = ["simpler", "harder", "other_language", "new_variant"] as const
export type AdaptInstruction = (typeof ADAPT_INSTRUCTIONS)[number]

export const adaptModelSchema = z.object({
  front: z.string().max(800).optional(),
  back: z.string().max(1200).optional(),
  cardType: z.string().max(30).optional(),
  block: z.record(z.string(), z.unknown()).optional(),
  explanation: z.string().max(1200).optional(),
  sources: z.array(z.string().max(20)).max(6),
})

export type AdaptItemInput = {
  instruction: AdaptInstruction
  /** ISO code or name of the language for `other_language`. */
  targetLanguage?: string
  item: { kind: ItemKind; payload: unknown; level: CognitiveLevel }
  element: { id: string; type: KnowledgeType; title: string; statement: string }
  /** The chunks the original (or its element) cites, in the order to show them. */
  chunks: PromptChunk[]
  /** Forms a question variant may use. */
  forms: ItemBlockType[]
  profile?: CourseProfile | null
  bypassCache?: boolean
}

export type AdaptedCandidate = {
  kind: ItemKind
  elementId: string
  level: CognitiveLevel
  /** Card: `{front, back, cardType}`. Question: the finalised block. Not validated. */
  payload: unknown
  explanation: string
  sourceChunkIds: string[]
  citedFallback: boolean
}

export type AdaptRun = {
  candidate: AdaptedCandidate
  repair(issues: string[]): Promise<{ ok: true; candidate: AdaptedCandidate; usage: LlmUsage } | { ok: false; error: GatewayError; usage: LlmUsage }>
}

export type AdaptItemOutcome =
  | { ok: true; envelope: FunctionEnvelope<{ candidate: AdaptedCandidate }>; run: AdaptRun; usage: LlmUsage }
  | { ok: false; error: GatewayError; usage: LlmUsage }

export async function adaptItem(input: AdaptItemInput, ctx: FunctionContext): Promise<AdaptItemOutcome> {
  if (input.chunks.length === 0) {
    return { ok: false, error: { kind: "invalid_output", reason: "no_sources", message: "The item has no source chunks to adapt from." }, usage: EMPTY_USAGE }
  }
  const { tagged, byTag } = tagChunks(input.chunks)
  const allowed = new Set(input.chunks.map((c) => c.id))
  const original =
    input.item.kind === "question"
      ? `${itemText("question", input.item.payload)}\nBlock JSON: ${blockJsonForPrompt((input.item.payload as { block?: unknown }).block)}`
      : itemText("card", input.item.payload)
  const elementText = `[${input.element.type}] ${input.element.title}: ${input.element.statement}`.replace(/\s+/g, " ").slice(0, 1500)
  const wrapper = createDataWrapper([original, elementText, ...tagged.map((t) => t.chunk.text)])
  const composed = await composePrompt(FUNCTION_ID, {
    nonce: wrapper.nonce,
    language: ctx.language,
    vars: {
      instruction: input.instruction,
      target_language: input.targetLanguage ?? "(same language as the original)",
      item_kind: input.item.kind,
      item_block: wrapper.wrap("other", original, { label: "original item" }),
      forms_block: input.item.kind === "question" ? formsBlock(input.forms) : "(not needed for a card)",
      element_block: wrapper.wrap("other", elementText, { label: "element" }),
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
      tier: "S",
      system: composed.system,
      messages,
      schema: adaptModelSchema,
      temperature: 0.2,
      maxOutputTokens: 2_500,
      userId: ctx.userId,
      moduleId: ctx.moduleId,
      jobId: ctx.jobId,
      promptVersion: `${FUNCTION_ID}@${composed.version}`,
      dataNonce: wrapper.nonce,
      cache: input.bypassCache ? "bypass" : "off",
    })
    await ctx.onUsage?.(result.usage, result.model)
    return result
  }

  const toCandidate = (raw: z.infer<typeof adaptModelSchema>): AdaptedCandidate | null => {
    const cited = resolveCitedChunks(raw.sources, byTag, allowed)
    const sources: LufSource[] = cited.chunkIds.map((id) => lufSource(input.chunks.find((c) => c.id === id)!))
    const base = { kind: input.item.kind, elementId: input.element.id, level: input.item.level, explanation: (raw.explanation ?? "").trim(), sourceChunkIds: cited.chunkIds, citedFallback: cited.fallback }
    if (input.item.kind === "card") {
      if (raw.front === undefined || raw.back === undefined) return null
      return { ...base, payload: { front: raw.front.trim(), back: raw.back.trim(), cardType: (raw.cardType ?? "").trim() } }
    }
    if (!raw.block) return null
    const tagToSource = new Map<string, LufSource>()
    for (const t of tagged) tagToSource.set(t.tag, lufSource(t.chunk))
    return { ...base, payload: finalizeQuestionBlock(raw.block, { elementId: input.element.id, level: input.item.level, sources, tagToSource }) }
  }

  const first = await call([{ role: "user", content: composed.task }])
  const usage = addUsage(EMPTY_USAGE, first.usage)
  if (!first.ok) return { ok: false, error: first.error, usage }
  const candidate = first.json ? toCandidate(first.json) : null
  if (!candidate) {
    return { ok: false, error: { kind: "invalid_output", message: `The model returned no ${input.item.kind} variant.` }, usage }
  }
  const run: AdaptRun = {
    candidate,
    async repair(issues) {
      const res = await call(repairMessages(composed.task, first.json, [`the variant: ${issues.join("; ")}`], '{"front": "...", "back": "...", "cardType": "...", "sources": [...]} or {"block": {...}, "explanation": "...", "sources": [...]}'))
      if (!res.ok) return { ok: false, error: res.error, usage: res.usage }
      const fixed = res.json ? toCandidate(res.json) : null
      if (!fixed) return { ok: false, error: { kind: "invalid_output", message: "The repair returned no variant." }, usage: res.usage }
      return { ok: true, candidate: fixed, usage: res.usage }
    },
  }
  return {
    ok: true,
    usage,
    run,
    envelope: buildEnvelope({
      functionId: FUNCTION_ID,
      promptVersion: composed.version,
      language: ctx.language ?? "",
      result: { candidate },
      sources: candidate.sourceChunkIds.map((id) => ({ chunk_id: id })),
      selfCheck: { grounded: candidate.sourceChunkIds.length > 0, notes: "candidate only; validators run in the item pipeline" },
      usage,
      model: first.model,
    }),
  }
}
