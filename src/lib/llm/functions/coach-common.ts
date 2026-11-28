import type { GradingChunk } from "@/lib/grading/types"
import type { FunctionContext } from "@/lib/knowledge/types"
import { gatewayGroundingChecker, type GroundingChecker, type GroundingVerdictKind } from "./check-grounding"
import { EMPTY_USAGE, type GatewayError, type LlmUsage } from "../types"

/**
 * Pieces shared by the coaching functions F14 (free recall) and F15 (explain-it).
 */

/** Chunk limits for the coaching prompts. */
export const COACH_MAX_CHUNKS = 10
export const COACH_MAX_CHUNK_CHARS = 1_200

export const trimChunks = (chunks: readonly GradingChunk[]): GradingChunk[] =>
  chunks.slice(0, COACH_MAX_CHUNKS).map((c) => ({ ...c, text: c.text.slice(0, COACH_MAX_CHUNK_CHARS) }))

export type SourceJudgement = { verdict: GroundingVerdictKind; note?: string }

export type JudgeOutcome =
  | { ok: true; verdicts: Map<string, SourceJudgement>; usage: LlmUsage }
  | { ok: false; error: GatewayError; usage: LlmUsage }

/**
 * "An error needs a source": statements the model calls wrong are checked
 * against the excerpts with the shared grounding check. `contradicted` keeps
 * the accusation; `supported` or `unsupported` withdraw it (the learner said
 * something the material backs or does not cover: not an error). Items
 * without any excerpt stay `unverified` and the model's verdict stands.
 */
export async function judgeAgainstSources(
  items: { id: string; statement: string }[],
  chunks: readonly GradingChunk[],
  ctx: FunctionContext,
  checker: GroundingChecker = gatewayGroundingChecker
): Promise<JudgeOutcome> {
  if (items.length === 0 || chunks.length === 0) return { ok: true, verdicts: new Map(), usage: EMPTY_USAGE }
  const use = chunks.slice(0, 5).map((c) => ({ id: c.id, text: c.text, locator: c.locator?.label }))
  const res = await checker.check(
    items.map((i) => ({ id: i.id, statement: i.statement, chunks: use })),
    ctx
  )
  if (!res.ok) return { ok: false, error: res.error, usage: res.usage }
  return {
    ok: true,
    usage: res.usage,
    verdicts: new Map(res.verdicts.map((v) => [v.id, { verdict: v.verdict, ...(v.note ? { note: v.note } : {}) }])),
  }
}

/** Exactly one question: the first one the model wrote, ending in a question mark. */
export function normalizeFollowUp(text: string): string {
  const t = text.replace(/\s+/g, " ").trim()
  if (t === "") return ""
  const end = t.indexOf("?")
  if (end >= 0) return t.slice(0, end + 1).trim()
  return `${t.replace(/[.!]+$/, "")}?`
}
