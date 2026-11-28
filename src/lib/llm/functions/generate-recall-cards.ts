import { z } from "zod"
import type { CourseProfile, KnowledgeType } from "@/lib/model"
import type { FunctionContext, PromptChunk } from "@/lib/knowledge/types"
import { allowedCardTypes } from "@/lib/items/forms"
import { repairMessages, resolveCitedChunks, settingsBlock, tagChunks } from "@/lib/items/prompt-helpers"
import { buildEnvelope, type FunctionEnvelope } from "../envelope"
import * as gateway from "../gateway"
import { composePrompt } from "../prompts"
import { createDataWrapper, wrapChunks } from "../untrusted"
import { addUsage, EMPTY_USAGE, type GatewayError, type LlmMessage, type LlmUsage } from "../types"

/**
 * F06 "Generate recall cards" (spec 4.2, tier S). Input: knowledge elements and
 * the chunks they come from. Output: atomic cards with a type and sources.
 * Prompt files: `prompts/F06/`.
 *
 * This module only produces CANDIDATES (what the model said, mapped back to
 * element ids and real chunk ids). The validation pipeline (`src/lib/items/`)
 * turns them into items: schema, card rules, grounding, duplicates. The result
 * carries a `repair` closure: one more model call with the failures of the code
 * stages, for the pipeline's single repair round.
 */

export const FUNCTION_ID = "F06" as const

export const cardsModelSchema = z.object({
  cards: z
    .array(
      z.object({
        element: z.string().max(20),
        front: z.string().max(800),
        back: z.string().max(1200),
        cardType: z.string().max(30),
        sources: z.array(z.string().max(20)).max(6),
      })
    )
    .max(60),
})
export type CardsModelOutput = z.infer<typeof cardsModelSchema>

export type CardElementInput = {
  id: string
  type: KnowledgeType
  title: string
  statement: string
  /** How many cards this element still needs. */
  wanted: number
  /** Chunk ids the element cites. */
  chunkIds: string[]
}

export type GenerateCardsInput = {
  topic: { title: string }
  elements: CardElementInput[]
  /** The chunks of these elements (every id in `elements[].chunkIds` should be here). */
  chunks: PromptChunk[]
  profile?: CourseProfile | null
  /** Skip the gateway cache (regeneration). */
  bypassCache?: boolean
}

export type CandidateCard = {
  elementId: string
  front: string
  back: string
  /** As the model wrote it; the schema stage checks it against `CARD_TYPES`. */
  cardType: string
  sourceChunkIds: string[]
  /** The model cited no usable chunk, the element's own chunks were used. */
  citedFallback: boolean
}

export type CardFailure = { card: CandidateCard; issues: string[] }

export type CardsRun = {
  candidates: CandidateCard[]
  /** Entries dropped before validation: unknown element, more cards than asked for. */
  dropped: { reason: "unknown_element" | "over_target"; element: string }[]
  /** One repair round for the failures of the code stages (spec 7.1 step 5). */
  repair(failures: CardFailure[]): Promise<{ ok: true; candidates: CandidateCard[]; usage: LlmUsage } | { ok: false; error: GatewayError; usage: LlmUsage }>
}

export type GenerateCardsOutcome =
  | { ok: true; envelope: FunctionEnvelope<{ candidates: CandidateCard[]; dropped: CardsRun["dropped"] }>; run: CardsRun; usage: LlmUsage }
  | { ok: false; error: GatewayError; usage: LlmUsage }

const MAX_OUTPUT_TOKENS = 4_000

export async function generateRecallCards(input: GenerateCardsInput, ctx: FunctionContext): Promise<GenerateCardsOutcome> {
  if (input.elements.length === 0 || input.chunks.length === 0) {
    return { ok: false, error: { kind: "invalid_output", reason: "no_material", message: "There are no elements or chunks to write cards from." }, usage: EMPTY_USAGE }
  }
  const { tagged, byTag, tagOf } = tagChunks(input.chunks)
  const elementTags = new Map(input.elements.map((e, i) => [`E${i + 1}`, e]))
  const elementsText = [...elementTags]
    .map(
      ([tag, e]) =>
        `${tag} [${e.type}] "${e.title.replace(/\s+/g, " ").slice(0, 200)}": ${e.statement.replace(/\s+/g, " ").slice(0, 1200)} | excerpts: ${e.chunkIds.map((id) => tagOf.get(id)).filter(Boolean).join(", ") || "-"} | card types allowed: ${allowedCardTypes(e.type).join(", ")} | cards wanted: ${e.wanted}`
    )
    .join("\n")
  const wrapper = createDataWrapper([...tagged.map((t) => t.chunk.text), elementsText, input.topic.title])
  const composed = await composePrompt(FUNCTION_ID, {
    nonce: wrapper.nonce,
    language: ctx.language,
    vars: {
      topic_title: input.topic.title.replace(/\s+/g, " ").slice(0, 200),
      profile_block: settingsBlock(input.profile),
      elements_block: wrapper.wrap("other", elementsText, { label: "elements" }),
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
      schema: cardsModelSchema,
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

  const toCandidates = (raw: CardsModelOutput["cards"], limit: boolean) => {
    const candidates: CandidateCard[] = []
    const dropped: CardsRun["dropped"] = []
    const perElement = new Map<string, number>()
    for (const c of raw) {
      const el = elementTags.get(c.element.trim())
      if (!el) {
        dropped.push({ reason: "unknown_element", element: c.element })
        continue
      }
      const n = (perElement.get(el.id) ?? 0) + 1
      perElement.set(el.id, n)
      if (limit && n > el.wanted) {
        dropped.push({ reason: "over_target", element: c.element })
        continue
      }
      const cited = resolveCitedChunks(c.sources, byTag, new Set(el.chunkIds))
      candidates.push({
        elementId: el.id,
        front: c.front.trim(),
        back: c.back.trim(),
        cardType: c.cardType.trim(),
        sourceChunkIds: cited.chunkIds,
        citedFallback: cited.fallback,
      })
    }
    return { candidates, dropped }
  }

  const first = await call([{ role: "user", content: composed.task }])
  const usage = addUsage(EMPTY_USAGE, first.usage)
  if (!first.ok) return { ok: false, error: first.error, usage }
  if (!first.json) return { ok: false, error: { kind: "invalid_output", message: "The model returned no cards." }, usage }
  const firstJson = first.json
  const { candidates, dropped } = toCandidates(firstJson.cards, true)
  const tagOfElement = new Map([...elementTags].map(([tag, e]) => [e.id, tag]))

  const run: CardsRun = {
    candidates,
    dropped,
    async repair(failures) {
      if (failures.length === 0) return { ok: true, candidates: [], usage: EMPTY_USAGE }
      const lines = failures.map(
        (f) => `card for ${tagOfElement.get(f.card.elementId)} (front: "${f.card.front.slice(0, 80)}"): ${f.issues.join("; ")}`
      )
      const res = await call(repairMessages(composed.task, firstJson, lines, '{"cards": [...]}'))
      if (!res.ok) return { ok: false, error: res.error, usage: res.usage }
      const fixed = toCandidates(res.json?.cards ?? [], false).candidates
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
      selfCheck: { grounded: candidates.every((c) => c.sourceChunkIds.length > 0), notes: "candidates only; grounding runs in the item pipeline" },
      usage,
      model: first.model,
    }),
  }
}
