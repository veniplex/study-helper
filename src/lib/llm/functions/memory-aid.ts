import { z } from "zod"
import type { ItemKind, KnowledgeType } from "@/lib/model"
import type { FunctionContext } from "@/lib/knowledge/types"
import type { MemoryAid } from "@/lib/items/types"
import { buildEnvelope, type FunctionEnvelope } from "../envelope"
import * as gateway from "../gateway"
import { composePrompt } from "../prompts"
import { createDataWrapper } from "../untrusted"
import type { GatewayError, LlmUsage } from "../types"
import { itemText } from "./item-helpers-functions"

/**
 * F11 "Memory aid on request" (spec 4.2, tier S). The only generating function
 * allowed to go beyond the learner's material: it is never an item, has no
 * sources, and its result is marked `ungrounded` for good. The label shown in the
 * UI ("memory aid, not from your material") is the UI's text, not this
 * module's. Prompt files: `prompts/F11/`.
 */

export const FUNCTION_ID = "F11" as const

export const AID_KINDS = ["mnemonic", "analogy", "example"] as const

export const memoryAidSchema = z.object({
  kind: z.enum(AID_KINDS),
  text: z.string().min(1).max(800),
  limits: z.string().max(300),
})

export type MemoryAidInput = {
  item: { kind: ItemKind; payload: unknown }
  element: { type: KnowledgeType; title: string; statement: string }
  /** What the learner asked for; the model may deviate when it does not fit. */
  requestedKind?: (typeof AID_KINDS)[number]
  bypassCache?: boolean
}

export type MemoryAidOutcome =
  | { ok: true; envelope: FunctionEnvelope<{ aid: MemoryAid }>; usage: LlmUsage }
  | { ok: false; error: GatewayError; usage: LlmUsage }

const MAX_WORDS = 120

export async function memoryAid(input: MemoryAidInput, ctx: FunctionContext, now: () => Date = () => new Date()): Promise<MemoryAidOutcome> {
  const itemBlock = itemText(input.item.kind, input.item.payload)
  const elementText = `[${input.element.type}] ${input.element.title}: ${input.element.statement}`.replace(/\s+/g, " ").slice(0, 1500)
  const wrapper = createDataWrapper([itemBlock, elementText])
  const composed = await composePrompt(FUNCTION_ID, {
    nonce: wrapper.nonce,
    language: ctx.language,
    vars: {
      requested_kind: input.requestedKind ?? "any (choose the best fit)",
      item_block: wrapper.wrap("other", itemBlock, { label: "item" }),
      element_block: wrapper.wrap("other", elementText, { label: "element" }),
    },
  })
  const result = await gateway.generate({
    functionId: FUNCTION_ID,
    tier: "S",
    system: composed.system,
    messages: [{ role: "user", content: composed.task }],
    schema: memoryAidSchema,
    temperature: 0.4,
    maxOutputTokens: 500,
    userId: ctx.userId,
    moduleId: ctx.moduleId,
    jobId: ctx.jobId,
    promptVersion: `${FUNCTION_ID}@${composed.version}`,
    dataNonce: wrapper.nonce,
    ...(input.bypassCache ? { cache: "bypass" as const } : {}),
  })
  await ctx.onUsage?.(result.usage, result.model)
  if (!result.ok) return { ok: false, error: result.error, usage: result.usage }
  const out = result.json
  const text = out?.text.replace(/\s+/g, " ").trim() ?? ""
  if (!out || text === "" || text.split(/\s+/).length > MAX_WORDS) {
    return { ok: false, error: { kind: "invalid_output", message: "The model returned no usable memory aid." }, usage: result.usage }
  }
  const aid: MemoryAid = {
    kind: out.kind,
    text,
    limits: out.limits.replace(/\s+/g, " ").trim(),
    ungrounded: true,
    promptVersion: `${FUNCTION_ID}@${composed.version}`,
    createdAt: now().toISOString(),
  }
  return {
    ok: true,
    usage: result.usage,
    envelope: buildEnvelope({
      functionId: FUNCTION_ID,
      promptVersion: composed.version,
      language: ctx.language ?? "",
      result: { aid },
      // The one function that is explicitly ungrounded (principle 2).
      selfCheck: { grounded: false, notes: "ungrounded memory aid" },
      usage: result.usage,
      model: result.model,
    }),
  }
}
