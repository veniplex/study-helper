import { z } from "zod"
import type { CourseProfile } from "@/lib/model"
import {
  finalizeTopicMap,
  type DraftTopic,
  type RawTopic,
} from "@/lib/knowledge/topic-map-validate"
import type { FunctionContext, PromptChunk } from "@/lib/knowledge/types"
import { estimateTokens } from "@/lib/ai/generation/budget"
import { fitChunksForTier } from "../context"
import { buildEnvelope, type FunctionEnvelope } from "../envelope"
import * as gateway from "../gateway"
import { composePrompt } from "../prompts"
import { createDataWrapper, wrapChunks, type DataWrapper } from "../untrusted"
import { addUsage, EMPTY_USAGE, type GatewayError, type LlmUsage } from "../types"

/**
 * F02 "Build topic map" (spec 4.1, tier L). Input: all leaf chunks of a course
 * in reading order. Output: topics with order, parent/child, prerequisites,
 * a deterministic effort estimate and the chunks each topic relies on.
 * Prompt files: `prompts/F02/` (single pass and map step) and
 * `prompts/F02/reduce/` (merge step).
 *
 * Large courses run map-reduce: the chunks are packed into windows that fit the
 * tier-L context (`fitChunksForTier`), every window yields draft topics, and the
 * drafts (titles and summaries only, never the chunk text) are merged by a
 * reduce call; a draft list too big for one call is reduced in halves first.
 * Everything the model returns is checked by `finalizeTopicMap` (code).
 */

export const FUNCTION_ID = "F02" as const

const topicSchema = z.object({
  key: z.string().min(1).max(40),
  title: z.string().min(1).max(300),
  summary: z.string().max(2000),
  parentKey: z.string().max(40).nullable(),
  prerequisiteKeys: z.array(z.string().max(40)).max(20),
  weight: z.number().min(1).max(10),
  chunks: z.array(z.string().max(20)).max(400),
  thin: z.boolean(),
})
export const topicMapSchema = z.object({ topics: z.array(topicSchema).max(250) })

const reduceTopicSchema = z.object({
  key: z.string().min(1).max(40),
  title: z.string().min(1).max(300),
  summary: z.string().max(2000),
  parentKey: z.string().max(40).nullable(),
  prerequisiteKeys: z.array(z.string().max(40)).max(20),
  weight: z.number().min(1).max(10),
  fromDrafts: z.array(z.string().max(60)).max(200),
  thin: z.boolean(),
})
export const topicReduceSchema = z.object({ topics: z.array(reduceTopicSchema).max(250) })

export type TopicMapMaterial = { id: string; name: string; summary?: string | null }

export type BuildTopicMapInput = {
  /** Leaf chunks in reading order. */
  chunks: PromptChunk[]
  /** Materials in reading order, for the overview (and their document summaries). */
  materials?: TopicMapMaterial[]
  profile?: CourseProfile | null
}

export type TopicMapResult = {
  topics: DraftTopic[]
  warnings: string[]
  uncoveredChunkIds: string[]
  /** Number of windows the chunks were split into (1 = single pass). */
  windows: number
}

export type TopicMapOutcome =
  | { ok: true; envelope: FunctionEnvelope<TopicMapResult>; usage: LlmUsage }
  | { ok: false; error: GatewayError; usage: LlmUsage }

/** Upper bound of one window, whatever the model could take: long contexts get worse, not better. */
const MAX_WINDOW_CONTEXT_TOKENS = 64_000
const RESERVE_TOKENS = 9_000
const MAX_OUTPUT_TOKENS = 7_000
const MAX_KNOWN_TITLES = 60
const MAX_SUMMARY_CHARS = 400

export function tagFor(index: number): string {
  return `C${index + 1}`
}

function profileBlock(profile: CourseProfile | null | undefined): string {
  if (!profile) return "(none)"
  const mix = Object.entries(profile.knowledgeMix ?? {})
    .map(([k, v]) => `${k} ${Math.round((v ?? 0) * 100)}%`)
    .join(", ")
  return [
    mix && `Knowledge mix: ${mix}`,
    profile.notations?.length ? `Notations: ${profile.notations.join(", ")}` : "",
  ]
    .filter(Boolean)
    .join("\n") || "(none)"
}

function materialsBlock(wrapper: DataWrapper, materials: TopicMapMaterial[]): string {
  if (materials.length === 0) return "(none)"
  const lines = materials.map((m, i) => {
    const summary = m.summary?.replace(/\s+/g, " ").trim().slice(0, MAX_SUMMARY_CHARS)
    return `${i + 1}. ${m.name}${summary ? ` - ${summary}` : ""}`
  })
  return wrapper.wrap("other", lines.join("\n"), { label: "materials" })
}

type Draft = {
  key: string
  title: string
  summary: string
  weight: number
  thin: boolean
  chunks: string[]
  materialNames: string[]
}

function draftsText(drafts: Draft[]): string {
  return drafts
    .map(
      (d) =>
        `[${d.key}] "${d.title}" - ${d.summary.replace(/\s+/g, " ").slice(0, 300)} (chunks: ${d.chunks.length}${d.thin ? ", thin" : ""}; files: ${d.materialNames.slice(0, 4).join(", ")})`
    )
    .join("\n")
}

export async function buildTopicMap(
  input: BuildTopicMapInput,
  ctx: FunctionContext
): Promise<TopicMapOutcome> {
  if (input.chunks.length === 0) {
    return {
      ok: false,
      error: { kind: "invalid_output", reason: "no_material", message: "There is no material to build a topic map from." },
      usage: EMPTY_USAGE,
    }
  }

  let usage = EMPTY_USAGE
  let model = ""
  const tagged = input.chunks.map((c, i) => ({ tag: tagFor(i), chunk: c }))
  const chunksByTag = new Map(tagged.map((t) => [t.tag, t.chunk]))
  const order = new Map(input.chunks.map((c, i) => [c.id, i]))
  const materials: TopicMapMaterial[] =
    input.materials ??
    [...new Map(input.chunks.map((c) => [c.materialId, { id: c.materialId, name: c.materialName }])).values()]

  const call = async <T>(
    promptId: string,
    wrapper: DataWrapper,
    composed: Awaited<ReturnType<typeof composePrompt>>,
    schema: z.ZodType<T>
  ): Promise<{ ok: true; json: T; version: string } | { ok: false; error: GatewayError }> => {
    await ctx.checkpoint?.()
    const result = await gateway.generate({
      functionId: FUNCTION_ID,
      tier: "L",
      system: composed.system,
      messages: [{ role: "user", content: composed.task }],
      schema,
      temperature: 0,
      maxOutputTokens: MAX_OUTPUT_TOKENS,
      userId: ctx.userId,
      moduleId: ctx.moduleId,
      jobId: ctx.jobId,
      promptVersion: `${promptId}@${composed.version}`,
      dataNonce: wrapper.nonce,
    })
    usage = addUsage(usage, result.usage)
    if (result.model) model = result.model
    await ctx.onUsage?.(result.usage, result.model)
    if (!result.ok) return { ok: false, error: result.error }
    if (!result.json) return { ok: false, error: { kind: "invalid_output", message: "The model returned no topics." } }
    return { ok: true, json: result.json, version: composed.version }
  }

  // ---- Windows -----------------------------------------------------------------
  const caps = await gateway.capabilities("L", ctx.userId)
  const contextTokens = Math.min(caps.contextTokens || 8192, MAX_WINDOW_CONTEXT_TOKENS)
  const windows: { tag: string; chunk: PromptChunk }[][] = []
  let rest = tagged.map((t) => ({ ...t, text: t.chunk.text }))
  while (rest.length > 0) {
    const fit = await fitChunksForTier(rest, {
      tier: "L",
      userId: ctx.userId,
      reserveTokens: RESERVE_TOKENS,
      safety: 0.8,
      capabilities: async () => ({ ...caps, contextTokens }),
    })
    // fitChunks always keeps at least one chunk when there is any budget; guard anyway.
    const kept = fit.chunks.length > 0 ? fit.chunks : rest.slice(0, 1)
    windows.push(kept)
    rest = rest.slice(kept.length)
  }

  // ---- Map (or single pass) ------------------------------------------------------
  const drafts: Draft[] = []
  let version = ""
  const rawSingle: RawTopic[] = []
  const known: string[] = []
  for (let w = 0; w < windows.length; w++) {
    const win = windows[w]!
    const wrapper = createDataWrapper([...win.map((t) => t.chunk.text), ...materials.map((m) => m.name)])
    const composed = await composePrompt(FUNCTION_ID, {
      nonce: wrapper.nonce,
      language: ctx.language,
      vars: {
        materials_block: materialsBlock(wrapper, materials),
        window_info:
          windows.length === 1
            ? "This is the whole course material."
            : `This is part ${w + 1} of ${windows.length} of the course material, read in order. Topics may continue from earlier parts or into later ones.`,
        known_topics_block: known.length
          ? wrapper.wrap("other", known.slice(-MAX_KNOWN_TITLES).join("\n"), { label: "earlier topics" })
          : "(none yet)",
        profile_block: profileBlock(input.profile),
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
    const out = await call(FUNCTION_ID, wrapper, composed, topicMapSchema)
    if (!out.ok) return { ok: false, error: out.error, usage }
    version = out.version
    // A window may only cite its own chunks; anything else is dropped by finalize.
    const own = new Set(win.map((t) => t.tag))
    if (windows.length === 1) {
      rawSingle.push(...out.json.topics)
    } else {
      for (const t of out.json.topics) {
        const tags = t.chunks.filter((c) => own.has(c))
        if (tags.length === 0) continue
        drafts.push({
          key: `w${w + 1}.${t.key}`,
          title: t.title,
          summary: t.summary,
          weight: t.weight,
          thin: t.thin,
          chunks: tags,
          materialNames: [...new Set(tags.map((tag) => chunksByTag.get(tag)?.materialName ?? ""))].filter(Boolean),
        })
        known.push(t.title)
      }
    }
  }

  // ---- Reduce ----------------------------------------------------------------------
  let raw: RawTopic[] = rawSingle
  const warnings: string[] = []
  if (windows.length > 1) {
    const reduced = await reduceDrafts(drafts, 0)
    if (!reduced.ok) return { ok: false, error: reduced.error, usage }
    raw = reduced.topics
    warnings.push(...reduced.warnings)
  }

  async function reduceDrafts(
    list: Draft[],
    depth: number
  ): Promise<{ ok: true; topics: RawTopic[]; warnings: string[] } | { ok: false; error: GatewayError }> {
    const budget = Math.floor((contextTokens - RESERVE_TOKENS) * 0.8)
    const text = draftsText(list)
    if (estimateTokens(text) > budget && list.length > 1 && depth < 6) {
      // Too many drafts for one call: reduce each half, then merge the two results.
      const mid = Math.ceil(list.length / 2)
      const a = await reduceDrafts(list.slice(0, mid), depth + 1)
      if (!a.ok) return a
      const b = await reduceDrafts(list.slice(mid), depth + 1)
      if (!b.ok) return b
      const asDrafts = (topics: RawTopic[], prefix: string): Draft[] =>
        topics.map((t) => ({
          key: `${prefix}.${t.key}`,
          title: t.title,
          summary: t.summary,
          weight: t.weight,
          thin: t.thin,
          chunks: t.chunks,
          materialNames: [...new Set(t.chunks.map((tag) => chunksByTag.get(tag)?.materialName ?? ""))].filter(Boolean),
        }))
      const merged = await reduceDrafts([...asDrafts(a.topics, `a${depth}`), ...asDrafts(b.topics, `b${depth}`)], depth + 1)
      return merged.ok ? { ...merged, warnings: [...a.warnings, ...b.warnings, ...merged.warnings] } : merged
    }
    const wrapper = createDataWrapper([text, ...materials.map((m) => m.name)])
    const composed = await composePrompt(`${FUNCTION_ID}/reduce`, {
      nonce: wrapper.nonce,
      language: ctx.language,
      vars: {
        materials_block: materialsBlock(wrapper, materials),
        profile_block: profileBlock(input.profile),
        draft_count: list.length,
        drafts_block: wrapper.wrap("other", text, { label: "draft topics" }),
      },
    })
    const out = await call(`${FUNCTION_ID}/reduce`, wrapper, composed, topicReduceSchema)
    if (!out.ok) return out
    const draftByKey = new Map(list.map((d) => [d.key, d]))
    const used = new Set<string>()
    const topics: RawTopic[] = []
    const localWarnings: string[] = []
    for (const t of out.json.topics) {
      const tags: string[] = []
      for (const key of t.fromDrafts) {
        const d = draftByKey.get(key)
        if (!d || used.has(key)) continue
        used.add(key)
        tags.push(...d.chunks)
      }
      topics.push({
        key: t.key,
        title: t.title,
        summary: t.summary,
        parentKey: t.parentKey,
        prerequisiteKeys: t.prerequisiteKeys,
        weight: t.weight,
        chunks: [...new Set(tags)],
        thin: t.thin,
      })
    }
    // The merge must not lose anything: a draft the model left out stays as its own topic.
    for (const d of list) {
      if (used.has(d.key)) continue
      localWarnings.push(`draft "${d.title}" was missing from the merge and was kept as its own topic`)
      topics.push({
        key: `keep.${d.key}`,
        title: d.title,
        summary: d.summary,
        parentKey: null,
        prerequisiteKeys: [],
        weight: d.weight,
        chunks: d.chunks,
        thin: d.thin,
      })
    }
    return { ok: true, topics, warnings: localWarnings }
  }

  const finalized = finalizeTopicMap(raw, chunksByTag, order)
  if (finalized.topics.length === 0) {
    return {
      ok: false,
      error: { kind: "invalid_output", reason: "no_topics", message: "No topic with source chunks could be built from this material." },
      usage,
    }
  }
  const result: TopicMapResult = {
    topics: finalized.topics,
    warnings: [...warnings, ...finalized.warnings],
    uncoveredChunkIds: finalized.uncoveredChunkIds,
    windows: windows.length,
  }
  return {
    ok: true,
    usage,
    envelope: buildEnvelope({
      functionId: FUNCTION_ID,
      promptVersion: version,
      language: ctx.language ?? "",
      result,
      sources: input.chunks.map((c) => ({
        chunk_id: c.id,
        material_id: c.materialId,
        ...(c.locator ? { locator: c.locator.label } : {}),
      })),
      usage,
      model,
    }),
  }
}
