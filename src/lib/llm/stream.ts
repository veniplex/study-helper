import "server-only"
import type { ModelMessage, ToolSet } from "ai"
import { normalizeUsage, recordAiAudit, recordAiUsage, usageFromError, type AiUsage } from "@/lib/ai/run"
import type { AiFunctionId } from "@/lib/model"
import { checkBudgets } from "./budget"
import { classifyError } from "./errors"
import * as provider from "./provider"
import type { StreamHandle } from "./provider"
import { resolveTierModel } from "./tiers"
import type { GatewayError, Tier } from "./types"

/**
 * Streaming for the tutor chat (F17) and the oral examiner (F16): same tier
 * resolution, budgets and typed errors as `generate`, plus usage accounting
 * that holds for every way a stream can end:
 *
 * - finished: the provider's total usage,
 * - aborted (client left, signal): the usage of the finished steps; when no step
 *   finished yet, an estimate from the prompt size (the provider billed the input),
 * - failed: the usage carried by the error, else the same estimate.
 *
 * The ledger is written exactly once per stream (`settled`), best effort.
 */

export type StreamRequest = {
  functionId: AiFunctionId
  tier: Tier
  system: string
  messages: ModelMessage[]
  tools?: ToolSet
  /** Tool-call rounds the model may take (1 = no tools loop). */
  maxSteps?: number
  temperature?: number
  maxOutputTokens?: number
  userId: string
  moduleId?: string | null
  conversationId?: string | null
  promptVersion?: string
  /**
   * Use this model ("providerId:modelId", already validated by the caller)
   * instead of the tier's. The 1.x chat lets the learner pick one.
   */
  modelRef?: string
  signal?: AbortSignal
  /** Called once when the stream ended, with how and what was counted. */
  onSettled?: (info: {
    status: "finish" | "abort" | "error"
    usage: AiUsage
    estimated: boolean
    error?: unknown
  }) => void | Promise<void>
}

export type StreamStart =
  | { ok: true; handle: StreamHandle; model: string }
  | { ok: false; error: GatewayError }

/** Rough input-token estimate for a stream that died before the provider reported usage. */
export function estimateInputTokens(system: string, messages: ModelMessage[]): number {
  const chars = system.length + messages.reduce((n, m) => n + JSON.stringify(m.content ?? "").length, 0)
  return Math.ceil(chars / 4)
}

export async function stream(req: StreamRequest): Promise<StreamStart> {
  let model = req.modelRef
  if (!model) {
    const resolved = await resolveTierModel(req.tier, req.userId)
    if (!resolved) return { ok: false, error: { kind: "unavailable", message: "No AI model is configured.", reason: "no_model" } }
    model = resolved.ref
  }
  const budget = await checkBudgets({ userId: req.userId })
  if (budget) return { ok: false, error: budget }

  const ref = model
  const startedAt = Date.now()
  let settled = false
  const settle = async (status: "finish" | "abort" | "error", raw: unknown, error?: unknown) => {
    if (settled) return
    settled = true
    let usage: AiUsage = normalizeUsage(raw)
    let estimated = false
    if (usage.totalTokens === 0 && status !== "finish") {
      const input = estimateInputTokens(req.system, req.messages)
      usage = { inputTokens: input, outputTokens: 0, totalTokens: input }
      estimated = true
    }
    try {
      const ctx = {
        userId: req.userId,
        model: ref,
        feature: req.functionId === "F17" ? "chat" : req.functionId,
        operation: "ai_generate" as const,
        moduleId: req.moduleId,
        conversationId: req.conversationId,
        entityType: "conversation",
        entityId: req.conversationId ?? req.functionId,
        entityLabel: req.functionId,
        functionId: req.functionId,
        promptVersion: req.promptVersion,
      }
      await recordAiUsage(ctx, usage)
      await recordAiAudit(ctx, usage, { latencyMs: Date.now() - startedAt, status: status === "finish" ? "ok" : "error" })
    } catch (e) {
      console.error("[llm] stream usage logging failed", e)
    }
    try {
      await req.onSettled?.({ status, usage, estimated, ...(error !== undefined ? { error } : {}) })
    } catch (e) {
      console.error("[llm] onSettled failed", e)
    }
  }

  try {
    const handle = await provider.callStream({
      ref,
      userId: req.userId,
      system: req.system,
      messages: req.messages,
      tools: req.tools,
      maxSteps: req.maxSteps,
      temperature: req.temperature,
      maxOutputTokens: req.maxOutputTokens,
      signal: req.signal,
      onFinish: (u) => void settle("finish", u),
      onAbort: (u) => void settle("abort", u),
      onError: (e) => void settle("error", usageFromError(e) ?? undefined, e),
    })
    return { ok: true, handle, model: ref }
  } catch (error) {
    await settle("error", usageFromError(error) ?? undefined, error)
    return { ok: false, error: classifyError(error) }
  }
}
