import { z } from "zod"
import type { FunctionContext } from "@/lib/knowledge/types"
import { estimateTokens } from "@/lib/ai/generation/budget"
import * as gateway from "../gateway"
import { composePrompt } from "../prompts"
import { createDataWrapper } from "../untrusted"
import { addUsage, EMPTY_USAGE, type GatewayError, type LlmUsage } from "../types"

/**
 * Grounding check (spec 7.2): is each statement supported by the chunks it
 * cites? Shared by every function that states subject content; F03 is the first
 * user. It is a pluggable step: `GroundingChecker` is the interface, the
 * gateway-based checker (tier S, prompt files `prompts/_checks/grounding/`) is
 * the default, and `skipGroundingChecker` is used in small-model mode, where the
 * element stays `unverified`.
 */

export const CHECK_ID = "_checks/grounding" as const

export type GroundingItem = {
  id: string
  statement: string
  /** The cited chunks the statement must be supported by. */
  chunks: { id: string; text: string; locator?: string }[]
}

export type GroundingVerdictKind = "supported" | "unsupported" | "contradicted" | "unverified"

export type GroundingVerdict = { id: string; verdict: GroundingVerdictKind; note?: string }

export type GroundingOutcome =
  | { ok: true; verdicts: GroundingVerdict[]; usage: LlmUsage; version: string | null }
  | { ok: false; error: GatewayError; usage: LlmUsage }

export interface GroundingChecker {
  /** `unverified` means the check did not run for that item (skipped or its call failed). */
  check(items: GroundingItem[], ctx: FunctionContext): Promise<GroundingOutcome>
}

const verdictSchema = z.object({
  verdicts: z
    .array(
      z.object({
        id: z.string().max(40),
        verdict: z.enum(["supported", "unsupported", "contradicted"]),
        note: z.string().max(400),
      })
    )
    .max(100),
})

/** Statements per call; keeps each call small enough for tier-S models. */
const MAX_ITEMS_PER_CALL = 8
const MAX_CHUNK_CHARS = 1_400
const MAX_CALL_TOKENS = 5_000

/** Never runs a model; every item stays unverified. For small-model mode. */
export const skipGroundingChecker: GroundingChecker = {
  async check(items) {
    return {
      ok: true,
      verdicts: items.map((i) => ({ id: i.id, verdict: "unverified" as const, note: "check skipped" })),
      usage: EMPTY_USAGE,
      version: null,
    }
  },
}

function itemText(item: GroundingItem): string {
  const excerpts = item.chunks
    .map((c) => `Excerpt${c.locator ? ` (${c.locator})` : ""}: ${c.text.replace(/\s+/g, " ").trim().slice(0, MAX_CHUNK_CHARS)}`)
    .join("\n")
  return `Statement ${item.id}: ${item.statement.replace(/\s+/g, " ").trim()}\n${excerpts}`
}

/** Splits items into calls by count and by size. */
function batches(items: GroundingItem[]): GroundingItem[][] {
  const out: GroundingItem[][] = []
  let cur: GroundingItem[] = []
  let tokens = 0
  for (const item of items) {
    const t = estimateTokens(itemText(item))
    if (cur.length > 0 && (cur.length >= MAX_ITEMS_PER_CALL || tokens + t > MAX_CALL_TOKENS)) {
      out.push(cur)
      cur = []
      tokens = 0
    }
    cur.push(item)
    tokens += t
  }
  if (cur.length > 0) out.push(cur)
  return out
}

/**
 * Default checker: tier S through the gateway. A budget stop is returned as an
 * error (the job pauses); any other failure of one batch leaves that batch
 * `unverified` rather than failing the whole run or guessing a verdict.
 */
export const gatewayGroundingChecker: GroundingChecker = {
  async check(items, ctx) {
    let usage = EMPTY_USAGE
    const verdicts: GroundingVerdict[] = []
    let version: string | null = null
    for (const batch of batches(items)) {
      await ctx.checkpoint?.()
      const text = batch.map(itemText).join("\n\n")
      const wrapper = createDataWrapper([text])
      const composed = await composePrompt(CHECK_ID, {
        nonce: wrapper.nonce,
        language: ctx.language,
        vars: { statements_block: wrapper.wrap("other", text, { label: "statements" }) },
      })
      version = composed.version
      const result = await gateway.generate({
        functionId: "F03",
        tier: "S",
        system: composed.system,
        messages: [{ role: "user", content: composed.task }],
        schema: verdictSchema,
        temperature: 0,
        maxOutputTokens: 1_200,
        userId: ctx.userId,
        moduleId: ctx.moduleId,
        jobId: ctx.jobId,
        promptVersion: `${CHECK_ID}@${composed.version}`,
        dataNonce: wrapper.nonce,
      })
      usage = addUsage(usage, result.usage)
      await ctx.onUsage?.(result.usage, result.model)
      if (!result.ok) {
        if (result.error.kind === "budget_exceeded") return { ok: false, error: result.error, usage }
        for (const i of batch) verdicts.push({ id: i.id, verdict: "unverified", note: result.error.kind })
        continue
      }
      const byId = new Map((result.json?.verdicts ?? []).map((v) => [v.id, v]))
      for (const i of batch) {
        const v = byId.get(i.id)
        verdicts.push(
          v
            ? { id: i.id, verdict: v.verdict, ...(v.note ? { note: v.note } : {}) }
            : { id: i.id, verdict: "unverified", note: "no verdict returned" }
        )
      }
    }
    return { ok: true, verdicts, usage, version }
  },
}
