import { z } from "zod"
import {
  KNOWLEDGE_TYPES,
  type CourseProfile,
  type KnowledgeElementDetails,
  type KnowledgeType,
} from "@/lib/model"
import { lexicalSupport, normalizeTitleKey, passesLexicalSupport, words } from "@/lib/knowledge/text"
import type { FunctionContext, PromptChunk } from "@/lib/knowledge/types"
import { fitChunksForTier } from "../context"
import { buildEnvelope, type FunctionEnvelope } from "../envelope"
import * as gateway from "../gateway"
import { composePrompt } from "../prompts"
import { createDataWrapper, wrapChunks } from "../untrusted"
import { addUsage, EMPTY_USAGE, type GatewayError, type LlmUsage } from "../types"

/**
 * F03 "Extract knowledge elements" (spec 4.1, tier L). Input: the chunks of ONE
 * topic. Output: knowledge elements of section 3, each with at least one
 * source. Prompt files: `prompts/F03/`.
 *
 * This module covers the first validation stages, all in code: the schema (by
 * the gateway), the source rule (every element cites chunks of THIS topic) and
 * the lexical pre-check (the statement's words and numbers occur in the cited
 * chunks). What survives is a candidate; the persistence step then runs the
 * grounding check, de-duplication and promotion (src/lib/knowledge/elements.ts).
 */

export const FUNCTION_ID = "F03" as const

const detailValue = z.union([z.string().max(600), z.number(), z.boolean(), z.array(z.string().max(300)).max(30)])

export const extractElementsSchema = z.object({
  elements: z
    .array(
      z.object({
        type: z.enum(KNOWLEDGE_TYPES),
        title: z.string().min(1).max(200),
        statement: z.string().min(1).max(1200),
        details: z.record(z.string().max(40), detailValue),
        prerequisiteTitles: z.array(z.string().max(200)).max(10),
        difficulty: z.number().min(1).max(5),
        sources: z
          .array(z.object({ chunk: z.string().max(20), quote: z.string().max(400) }))
          .max(8),
      })
    )
    .max(80),
})
export type ExtractElementsModelOutput = z.infer<typeof extractElementsSchema>

export type ElementSource = { chunkId: string; materialId: string; quote: string }

/** An element that passed schema, source rule and lexical pre-check. */
export type CandidateElement = {
  type: KnowledgeType
  title: string
  titleKey: string
  statement: string
  details: KnowledgeElementDetails
  prerequisiteTitles: string[]
  difficulty: number
  sources: ElementSource[]
  /** Share of the statement's vocabulary found in the cited chunks. */
  overlap: number
}

export type RejectReason =
  | "no_source"
  | "unknown_source"
  | "lexical_unsupported"
  | "duplicate_title"
  | "empty"

export type RejectedElement = { title: string; reason: RejectReason; detail?: string }

export type ExtractElementsInput = {
  topic: { id: string; title: string; summary?: string | null }
  /** The topic's chunks in reading order. */
  chunks: PromptChunk[]
  profile?: CourseProfile | null
  /** Elements of this topic that already exist (the model should not repeat them). */
  known?: { title: string; statement: string }[]
}

export type ExtractElementsResult = {
  elements: CandidateElement[]
  rejected: RejectedElement[]
  /** Elements whose citation pointed at the wrong chunk and was re-pointed to the best one. */
  recited: number
  windows: number
}

export type ExtractElementsOutcome =
  | { ok: true; envelope: FunctionEnvelope<ExtractElementsResult>; usage: LlmUsage }
  | { ok: false; error: GatewayError; usage: LlmUsage }

const MAX_WINDOW_CONTEXT_TOKENS = 48_000
const RESERVE_TOKENS = 6_000
const MAX_OUTPUT_TOKENS = 6_000
const MAX_ELEMENTS_PER_TOPIC = 80
const MAX_DETAILS_CHARS = 2_000
const QUOTE_CHARS = 160

function profileBlock(profile: CourseProfile | null | undefined): string {
  if (!profile) return "(none)"
  const parts = [
    profile.notations?.length ? `Notations in use: ${profile.notations.join(", ")}` : "",
    profile.terminologyStrictness ? `Terminology strictness: ${profile.terminologyStrictness}` : "",
  ].filter(Boolean)
  return parts.join("\n") || "(none)"
}

function tag(index: number): string {
  return `C${index + 1}`
}

function cleanDetails(details: Record<string, unknown>): KnowledgeElementDetails {
  const out: KnowledgeElementDetails = {}
  let size = 0
  for (const [k, v] of Object.entries(details)) {
    if (!/^[A-Za-z][A-Za-z0-9_]*$/.test(k) || v === "" || (Array.isArray(v) && v.length === 0)) continue
    size += k.length + JSON.stringify(v).length
    if (size > MAX_DETAILS_CHARS) break
    out[k] = v
  }
  return out
}

/** A quote counts only when it really occurs in the cited chunk (whitespace and case aside). */
function verifiedQuote(quote: string, chunkText: string): string {
  const q = quote.trim()
  if (q.length >= 8 && words(chunkText).join(" ").includes(words(q).join(" "))) return q.slice(0, QUOTE_CHARS)
  return chunkText.replace(/\s+/g, " ").trim().slice(0, QUOTE_CHARS)
}

/**
 * Stages 2 and 3 for one model output: source rule and lexical pre-check. Pure,
 * so tests and the eval script can run it on any output.
 */
export function screenElements(
  raw: ExtractElementsModelOutput["elements"],
  chunksByTag: Map<string, PromptChunk>,
  allChunks: PromptChunk[]
): { elements: CandidateElement[]; rejected: RejectedElement[]; recited: number } {
  const elements: CandidateElement[] = []
  const rejected: RejectedElement[] = []
  let recited = 0
  for (const e of raw) {
    const title = e.title.trim()
    const statement = e.statement.trim()
    if (!title || !statement) {
      rejected.push({ title: title || "(untitled)", reason: "empty" })
      continue
    }
    if (e.sources.length === 0) {
      rejected.push({ title, reason: "no_source" })
      continue
    }
    const cited: { chunk: PromptChunk; quote: string }[] = []
    for (const s of e.sources) {
      const chunk = chunksByTag.get(s.chunk.trim())
      if (chunk && !cited.some((c) => c.chunk.id === chunk.id)) cited.push({ chunk, quote: s.quote })
    }
    if (cited.length === 0) {
      rejected.push({ title, reason: "unknown_source", detail: e.sources.map((s) => s.chunk).join(",") })
      continue
    }
    let check = lexicalSupport(statement, cited.map((c) => c.chunk.text))
    if (!passesLexicalSupport(check)) {
      // The statement may be right and the tag wrong (small models miscount):
      // accept it only if ONE chunk of this topic carries it on its own.
      let best: { chunk: PromptChunk; check: ReturnType<typeof lexicalSupport> } | null = null
      for (const chunk of allChunks) {
        const c = lexicalSupport(statement, [chunk.text])
        if (passesLexicalSupport(c) && (!best || c.overlap > best.check.overlap)) best = { chunk, check: c }
      }
      if (!best) {
        rejected.push({
          title,
          reason: "lexical_unsupported",
          detail: `overlap ${check.overlap.toFixed(2)}${check.missingNumbers.length ? `, numbers not in source: ${check.missingNumbers.join(" ")}` : ""}`,
        })
        continue
      }
      cited.length = 0
      cited.push({ chunk: best.chunk, quote: "" })
      check = best.check
      recited++
    }
    elements.push({
      type: e.type,
      title: title.slice(0, 200),
      titleKey: normalizeTitleKey(title),
      statement: statement.slice(0, 1200),
      details: cleanDetails(e.details),
      prerequisiteTitles: e.prerequisiteTitles.map((p) => p.trim()).filter(Boolean),
      difficulty: Math.min(5, Math.max(1, Math.round(e.difficulty))),
      sources: cited.map((c) => ({
        chunkId: c.chunk.id,
        materialId: c.chunk.materialId,
        quote: verifiedQuote(c.quote, c.chunk.text),
      })),
      overlap: check.overlap,
    })
  }
  return { elements, rejected, recited }
}

export async function extractKnowledgeElements(
  input: ExtractElementsInput,
  ctx: FunctionContext
): Promise<ExtractElementsOutcome> {
  if (input.chunks.length === 0) {
    return {
      ok: false,
      error: { kind: "invalid_output", reason: "no_material", message: "This topic has no source chunks." },
      usage: EMPTY_USAGE,
    }
  }

  let usage = EMPTY_USAGE
  let model = ""
  let version = ""
  const tagged = input.chunks.map((c, i) => ({ tag: tag(i), chunk: c, text: c.text }))

  const caps = await gateway.capabilities("L", ctx.userId)
  const contextTokens = Math.min(caps.contextTokens || 8192, MAX_WINDOW_CONTEXT_TOKENS)
  const windows: typeof tagged[] = []
  let rest = tagged
  while (rest.length > 0) {
    const fit = await fitChunksForTier(rest, {
      tier: "L",
      userId: ctx.userId,
      reserveTokens: RESERVE_TOKENS,
      safety: 0.8,
      capabilities: async () => ({ ...caps, contextTokens }),
    })
    const kept = fit.chunks.length > 0 ? fit.chunks : rest.slice(0, 1)
    windows.push(kept)
    rest = rest.slice(kept.length)
  }

  const accepted: CandidateElement[] = []
  const rejected: RejectedElement[] = []
  let recited = 0
  const seen = new Set<string>()
  const known: { title: string; statement: string }[] = [...(input.known ?? [])]
  for (const k of known) seen.add(normalizeTitleKey(k.title))

  for (let w = 0; w < windows.length; w++) {
    const win = windows[w]!
    await ctx.checkpoint?.()
    const knownText = known
      .slice(-60)
      .map((k) => `- ${k.title}`)
      .join("\n")
    const wrapper = createDataWrapper([
      ...win.map((t) => t.chunk.text),
      input.topic.title,
      input.topic.summary ?? "",
      knownText,
    ])
    const composed = await composePrompt(FUNCTION_ID, {
      nonce: wrapper.nonce,
      language: ctx.language,
      vars: {
        topic_title: input.topic.title.replace(/\s+/g, " ").slice(0, 200),
        topic_summary: (input.topic.summary ?? "").replace(/\s+/g, " ").slice(0, 600) || "(none)",
        profile_block: profileBlock(input.profile),
        known_elements_block: known.length ? wrapper.wrap("other", knownText, { label: "known elements" }) : "(none)",
        part_info:
          windows.length === 1
            ? "This is all the material of the topic."
            : `This is part ${w + 1} of ${windows.length} of the topic's material, read in order.`,
        chunk_count: win.length,
        chunks_block: wrapChunks(
          wrapper,
          win.map((t) => ({
            id: t.tag,
            text: t.chunk.text,
            materialId: t.chunk.materialName,
            locator: t.chunk.locator?.label,
            headingPath: t.chunk.headingPath?.join(" > "),
          }))
        ),
      },
    })
    version = composed.version
    const result = await gateway.generate({
      functionId: FUNCTION_ID,
      tier: "L",
      system: composed.system,
      messages: [{ role: "user", content: composed.task }],
      schema: extractElementsSchema,
      temperature: 0,
      maxOutputTokens: MAX_OUTPUT_TOKENS,
      userId: ctx.userId,
      moduleId: ctx.moduleId,
      jobId: ctx.jobId,
      promptVersion: `${FUNCTION_ID}@${composed.version}`,
      dataNonce: wrapper.nonce,
    })
    usage = addUsage(usage, result.usage)
    if (result.model) model = result.model
    await ctx.onUsage?.(result.usage, result.model)
    if (!result.ok) return { ok: false, error: result.error, usage }
    if (!result.json) {
      return { ok: false, error: { kind: "invalid_output", message: "The model returned no elements." }, usage }
    }

    // A window may only cite its own chunks.
    const winTags = new Map(win.map((t) => [t.tag, t.chunk]))
    const screened = screenElements(result.json.elements, winTags, win.map((t) => t.chunk))
    recited += screened.recited
    rejected.push(...screened.rejected)
    for (const el of screened.elements) {
      if (seen.has(el.titleKey)) {
        rejected.push({ title: el.title, reason: "duplicate_title" })
        continue
      }
      if (accepted.length >= MAX_ELEMENTS_PER_TOPIC) break
      seen.add(el.titleKey)
      accepted.push(el)
      known.push({ title: el.title, statement: el.statement })
    }
  }

  const result: ExtractElementsResult = { elements: accepted, rejected, recited, windows: windows.length }
  const sources = [...new Map(accepted.flatMap((e) => e.sources).map((s) => [s.chunkId, s])).values()]
  return {
    ok: true,
    usage,
    envelope: buildEnvelope({
      functionId: FUNCTION_ID,
      promptVersion: version,
      language: ctx.language ?? "",
      result,
      sources: sources.map((s) => ({ chunk_id: s.chunkId, material_id: s.materialId })),
      selfCheck: { grounded: accepted.every((e) => e.sources.length > 0), notes: "lexical pre-check only" },
      usage,
      model,
    }),
  }
}
