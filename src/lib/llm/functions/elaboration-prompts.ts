import { z } from "zod"
import type { ItemKind, KnowledgeType } from "@/lib/model"
import type { FunctionContext } from "@/lib/knowledge/types"
import type { ElaborationPrompt } from "@/lib/items/types"
import { buildEnvelope, type FunctionEnvelope } from "../envelope"
import * as gateway from "../gateway"
import { composePrompt } from "../prompts"
import { createDataWrapper } from "../untrusted"
import type { GatewayError, LlmUsage } from "../types"
import { itemText } from "./item-helpers-functions"

/**
 * F10 "Elaboration prompts" (spec 4.2, tier S): one or two "why" or "how does
 * this relate" follow-ups for an item. They are questions to think about; they
 * state no facts, so there is nothing to ground. Prompt files: `prompts/F10/`.
 */

export const FUNCTION_ID = "F10" as const

export const elaborationSchema = z.object({
  prompts: z.array(z.object({ kind: z.enum(["why", "relate"]), text: z.string().min(1).max(400) })).min(1).max(4),
})

export type ElaborationInput = {
  item: { kind: ItemKind; payload: unknown }
  element: { type: KnowledgeType; title: string; statement: string }
  related: { title: string; statement: string }[]
  bypassCache?: boolean
}

export type ElaborationOutcome =
  | { ok: true; envelope: FunctionEnvelope<{ prompts: ElaborationPrompt[] }>; usage: LlmUsage }
  | { ok: false; error: GatewayError; usage: LlmUsage }

const MAX_WORDS = 40

export async function elaborationPrompts(input: ElaborationInput, ctx: FunctionContext): Promise<ElaborationOutcome> {
  const itemBlock = itemText(input.item.kind, input.item.payload)
  const elementText = `[${input.element.type}] ${input.element.title}: ${input.element.statement}`.replace(/\s+/g, " ").slice(0, 1500)
  const relatedText = input.related.slice(0, 12).map((r) => `- ${r.title.replace(/\s+/g, " ").slice(0, 160)}: ${r.statement.replace(/\s+/g, " ").slice(0, 240)}`).join("\n")
  const wrapper = createDataWrapper([itemBlock, elementText, relatedText])
  const composed = await composePrompt(FUNCTION_ID, {
    nonce: wrapper.nonce,
    language: ctx.language,
    vars: {
      item_block: wrapper.wrap("other", itemBlock, { label: "item" }),
      element_block: wrapper.wrap("other", elementText, { label: "element" }),
      related_block: relatedText ? wrapper.wrap("other", relatedText, { label: "related elements" }) : "(none)",
    },
  })
  const result = await gateway.generate({
    functionId: FUNCTION_ID,
    tier: "S",
    system: composed.system,
    messages: [{ role: "user", content: composed.task }],
    schema: elaborationSchema,
    temperature: 0,
    maxOutputTokens: 600,
    userId: ctx.userId,
    moduleId: ctx.moduleId,
    jobId: ctx.jobId,
    promptVersion: `${FUNCTION_ID}@${composed.version}`,
    dataNonce: wrapper.nonce,
    ...(input.bypassCache ? { cache: "bypass" as const } : {}),
  })
  await ctx.onUsage?.(result.usage, result.model)
  if (!result.ok) return { ok: false, error: result.error, usage: result.usage }
  const own = String(((input.item.payload ?? {}) as Record<string, unknown>).front ?? "").trim().toLowerCase()
  const prompts = (result.json?.prompts ?? [])
    .map((p) => ({ kind: p.kind, text: p.text.replace(/\s+/g, " ").trim() }))
    .filter((p) => p.text.split(/\s+/).length <= MAX_WORDS && p.text.toLowerCase() !== own)
    .slice(0, 2)
  if (prompts.length === 0) {
    return { ok: false, error: { kind: "invalid_output", message: "The model returned no usable elaboration prompt." }, usage: result.usage }
  }
  return {
    ok: true,
    usage: result.usage,
    envelope: buildEnvelope({
      functionId: FUNCTION_ID,
      promptVersion: composed.version,
      language: ctx.language ?? "",
      result: { prompts },
      selfCheck: { grounded: true, notes: "questions only, no statements to ground" },
      usage: result.usage,
      model: result.model,
    }),
  }
}
