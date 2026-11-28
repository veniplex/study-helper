import "server-only"
import { createHash } from "node:crypto"
import { runAi, usageFromError } from "@/lib/ai/run"
import type { AiFunctionId } from "@/lib/model"
import { checkBudgets, noteJobUsage } from "./budget"
import { cacheKey, getLlmCacheStore, normalizeForKey, type CacheEntry } from "./cache"
import { FUNCTION_REQUIREMENTS, requireCapability } from "./capabilities"
import { classifyError } from "./errors"
import * as provider from "./provider"
import type { ModelCall, ModelCallResult } from "./provider"
import { extractJson, toJsonSchema, validateAgainst, type ValidationResult } from "./schema"
import { resolveTierModel } from "./tiers"
import {
  addUsage,
  EMPTY_USAGE,
  type AudioRef,
  type Capabilities,
  type CacheMode,
  type GatewayError,
  type GenerateFail,
  type GenerateRequest,
  type GenerateResult,
  type LlmMessage,
  type LlmUsage,
  type SchemaInput,
  type SpeechResult,
  type Tier,
  type Transcript,
} from "./types"

/**
 * The LLM gateway (spec 8.3). Every new AI function (F01..F20) calls this and
 * nothing else: it resolves the tier to a model through the existing provider
 * registry (BYOK keys included), enforces budgets, serves the cache, runs
 * structured output with at most one repair call, accounts every call in the
 * usage ledger and returns typed failures instead of throwing, so the app
 * stays usable when the model is unreachable.
 */

const debug = () => process.env.LLM_DEBUG === "1"

type CallContext = { userId: string; moduleId?: string | null; jobId?: string | null }

function fail(error: GatewayError, usage: LlmUsage = EMPTY_USAGE, model?: string): GenerateFail {
  return { ok: false, error, usage, ...(model ? { model } : {}) }
}

function sha(value: string): string {
  return createHash("sha256").update(value).digest("hex")
}

function withJsonInstructions(system: string, schema: Record<string, unknown>): string {
  return `${system}\n\nOutput format: respond with a single JSON value that conforms to the JSON Schema below and nothing else (no prose, no markdown fences).\nJSON Schema:\n${JSON.stringify(schema)}`
}

function repairPrompt(issues: string[]): string {
  return `Your previous reply did not pass validation:\n${issues.map((i) => `- ${i}`).join("\n")}\nReply again with ONLY the corrected JSON value that conforms to the schema.`
}

// ---- Capabilities ---------------------------------------------------------------

export async function capabilities(tier: Tier, userId: string): Promise<Capabilities> {
  const resolved = await resolveTierModel(tier, userId)
  const [audioIn, audioOut] = await Promise.all([
    provider.hasTranscriber(userId).catch(() => false),
    provider.hasSpeaker(userId).catch(() => false),
  ])
  const traits = resolved ? await provider.traitsForRef(resolved.ref) : null
  return {
    jsonSchema: traits?.jsonSchema ?? false,
    vision: traits?.vision ?? false,
    audioIn,
    audioOut,
    contextTokens: traits?.contextTokens ?? 0,
  }
}

/** Whether a function can run at all for this user, and why not (UI: disabled state). */
export async function functionAvailability(
  functionId: AiFunctionId,
  userId: string
): Promise<{ available: true } | { available: false; error: GatewayError }> {
  const need = FUNCTION_REQUIREMENTS[functionId]
  const tier = need.tier ?? "S"
  const resolved = await resolveTierModel(tier, userId)
  if (!resolved) {
    return { available: false, error: { kind: "unavailable", message: "No AI model is configured.", reason: "no_model" } }
  }
  const missing = requireCapability(await capabilities(tier, userId), ...need.needs)
  return missing ? { available: false, error: missing } : { available: true }
}

// ---- generate ---------------------------------------------------------------------

export async function generate<T = unknown>(req: GenerateRequest<T>): Promise<GenerateResult<T>> {
  const resolved = await resolveTierModel(req.tier, req.userId)
  if (!resolved) {
    return fail({ kind: "unavailable", message: "No AI model is configured.", reason: "no_model" })
  }
  const model = resolved.ref
  const schema = req.schema
  const schemaJson = schema ? toJsonSchema(schema) : undefined

  // -- cache (before budgets: a hit costs nothing) --
  const mode: CacheMode = req.cache ?? ((req.temperature ?? 0) <= 0.3 ? "use" : "off")
  const strip = (s: string) => (req.dataNonce ? s.split(req.dataNonce).join("<nonce>") : s)
  const key =
    mode === "off"
      ? undefined
      : cacheKey({
          functionId: req.functionId,
          promptVersion: req.promptVersion,
          model,
          input:
            req.cacheKeyInput !== undefined
              ? { key: req.cacheKeyInput, system: sha(normalizeSystem(strip(req.system))) }
              : {
                  system: strip(req.system),
                  messages: req.messages.map((m) => ({ role: m.role, content: strip(m.content) })),
                  schema: schemaJson ?? null,
                  temperature: req.temperature ?? null,
                  maxOutputTokens: req.maxOutputTokens ?? null,
                  images: (req.images ?? []).map((i) =>
                    sha(typeof i.data === "string" ? i.data : Buffer.from(i.data).toString("base64"))
                  ),
                },
        })
  const store = getLlmCacheStore()
  if (key && mode === "use") {
    const hit = await store.get(key)
    if (hit) {
      if (!schema) return { ok: true, text: hit.text, usage: EMPTY_USAGE, model: hit.model, promptVersion: req.promptVersion, cached: true }
      const valid = validateAgainst(schema, hit.json)
      if (valid.ok) {
        return { ok: true, json: valid.value, usage: EMPTY_USAGE, model: hit.model, promptVersion: req.promptVersion, cached: true }
      }
      // A stale entry that no longer validates is ignored and overwritten below.
    }
  }

  // -- budgets --
  const budget = await checkBudgets({ userId: req.userId, jobId: req.jobId })
  if (budget) return fail(budget, EMPTY_USAGE, model)

  // -- capability guard --
  const traits = await provider.traitsForRef(model)
  if (req.images && req.images.length > 0 && traits && !traits.vision) {
    return fail(
      { kind: "unavailable", message: "The selected model cannot read images.", reason: "capability:vision" },
      EMPTY_USAGE,
      model
    )
  }

  // -- call(s) --
  let usage = EMPTY_USAGE
  const attempt = async (call: () => Promise<ModelCallResult>) => {
    try {
      const r = await runAi(
        {
          userId: req.userId,
          model,
          feature: req.functionId,
          operation: "ai_generate",
          moduleId: req.moduleId,
          jobId: req.jobId,
          entityType: "ai_function",
          entityId: req.jobId ?? req.functionId,
          entityLabel: req.functionId,
          functionId: req.functionId,
          promptVersion: req.promptVersion,
        },
        call
      )
      usage = addUsage(usage, { ...r.aiUsage, calls: 1 })
      return { ok: true as const, result: r as ModelCallResult }
    } catch (error) {
      usage = addUsage(usage, { ...(usageFromError(error) ?? {}), calls: 1 })
      return { ok: false as const, error }
    }
  }
  const finish = <R extends GenerateResult<T>>(result: R): R => {
    noteJobUsage(req.jobId, usage.totalTokens)
    return result
  }

  const base: ModelCall = {
    ref: model,
    userId: req.userId,
    system: req.system,
    messages: req.messages,
    images: req.images,
    temperature: req.temperature,
    maxOutputTokens: req.maxOutputTokens,
    signal: req.signal,
  }
  if (debug()) console.debug(`[llm] ${req.functionId} v${req.promptVersion ?? "?"} ${model}\n${req.system}\n${JSON.stringify(req.messages)}`)

  const store_ = async (entry: Omit<CacheEntry, "storedAt" | "usage" | "model">) => {
    if (!key) return
    try {
      await store.set(key, { ...entry, usage, model, promptVersion: req.promptVersion, storedAt: Date.now() })
    } catch (error) {
      console.error("[llm] cache write failed", error)
    }
  }
  const ok = (r: { json?: T; text?: string }): GenerateResult<T> =>
    finish({ ok: true, ...r, usage, model, promptVersion: req.promptVersion, cached: false })

  // Plain text
  if (!schema || !schemaJson) {
    const first = await attempt(() => provider.callText(base))
    if (!first.ok) return finish(fail(classifyError(first.error), usage, model))
    if (first.result.finishReason === "content-filter") {
      return finish(fail({ kind: "refused", message: "The model declined to answer." }, usage, model))
    }
    await store_({ text: first.result.text })
    return ok({ text: first.result.text })
  }

  // Structured: native schema mode when available, JSON-in-text otherwise.
  const textSystem = withJsonInstructions(req.system, schemaJson)
  const first = await attempt(() =>
    traits?.jsonSchema
      ? provider.callStructured({ ...base, schema })
      : provider.callText({ ...base, system: textSystem })
  )
  if (!first.ok) return finish(fail(classifyError(first.error), usage, model))
  if (first.result.finishReason === "content-filter") {
    return finish(fail({ kind: "refused", message: "The model declined to answer." }, usage, model))
  }

  const evaluate = (r: ModelCallResult): ValidationResult<T> => {
    const candidate = r.object !== undefined ? r.object : r.parseFailed ? undefined : extractJson(r.text)
    return candidate === undefined
      ? ({ ok: false, issues: ["The output is not valid JSON."] } satisfies ValidationResult<T>)
      : validateAgainst(schema, candidate)
  }

  let validation = evaluate(first.result)
  if (validation.ok) {
    await store_({ json: validation.value })
    return ok({ json: validation.value })
  }

  // Exactly one repair call, with the validation errors. Images are not resent:
  // the failure is about format, and they dominate the token cost.
  const previous = first.result.text || "(no output)"
  const repairMessages: LlmMessage[] = [
    ...req.messages,
    { role: "assistant", content: previous },
    { role: "user", content: repairPrompt(validation.issues) },
  ]
  const second = await attempt(() =>
    provider.callText({ ...base, system: textSystem, messages: repairMessages, images: undefined, temperature: 0 })
  )
  if (!second.ok) return finish(fail(classifyError(second.error), usage, model))
  validation = evaluate(second.result)
  if (validation.ok) {
    await store_({ json: validation.value })
    return ok({ json: validation.value })
  }
  return finish(
    fail(
      {
        kind: "invalid_output",
        message: "The model did not produce valid structured output, even after one repair attempt.",
        issues: validation.issues,
      },
      usage,
      model
    )
  )
}

function normalizeSystem(s: string): string {
  return String(normalizeForKey(s))
}

// ---- embed / transcribe / speak -----------------------------------------------------

export type EmbedResult =
  | { ok: true; embeddings: number[][]; usage: LlmUsage; model: string }
  | { ok: false; error: GatewayError; usage: LlmUsage; model?: string }

export async function embed(texts: string[], ctx: CallContext): Promise<EmbedResult> {
  const ref = await provider.embeddingRef()
  if (!ref) return fail({ kind: "unavailable", message: "No embedding model is configured.", reason: "no_embedding_model" })
  const budget = await checkBudgets({ userId: ctx.userId, jobId: ctx.jobId })
  if (budget) return fail(budget, EMPTY_USAGE, ref)
  let usage = EMPTY_USAGE
  try {
    const r = await runAi(
      { userId: ctx.userId, model: ref, feature: "embedding", operation: "ai_embed", moduleId: ctx.moduleId, jobId: ctx.jobId, audit: false },
      () => provider.callEmbed({ ref, userId: ctx.userId, texts })
    )
    usage = addUsage(usage, { ...r.aiUsage, calls: 1 })
    noteJobUsage(ctx.jobId, usage.totalTokens)
    return { ok: true, embeddings: r.embeddings, usage, model: ref }
  } catch (error) {
    return fail(classifyError(error), addUsage(usage, { ...(usageFromError(error) ?? {}), calls: 1 }), ref)
  }
}

export type TranscribeResult =
  | ({ ok: true; usage: LlmUsage } & Transcript)
  | { ok: false; error: GatewayError; usage: LlmUsage }

export async function transcribe(audio: AudioRef, ctx: CallContext): Promise<TranscribeResult> {
  const t = await provider.resolveTranscriber(ctx.userId)
  if (!t) return fail({ kind: "unavailable", message: "No transcription model is configured.", reason: "no_transcription_model" })
  const budget = await checkBudgets({ userId: ctx.userId, jobId: ctx.jobId })
  if (budget) return fail(budget, EMPTY_USAGE, t.ref)
  try {
    const r = await runAi(
      { userId: ctx.userId, model: t.ref, feature: "transcription", operation: "ai_transcribe", moduleId: ctx.moduleId, jobId: ctx.jobId, entityType: "material" },
      () => t.run(audio)
    )
    return { ok: true, text: r.text.trim(), model: t.ref, usage: addUsage(EMPTY_USAGE, { ...r.aiUsage, calls: 1 }) }
  } catch (error) {
    return fail(classifyError(error), addUsage(EMPTY_USAGE, { calls: 1 }), t.ref)
  }
}

export type SpeakResult =
  | ({ ok: true; usage: LlmUsage } & SpeechResult)
  | { ok: false; error: GatewayError; usage: LlmUsage }

/** Optional text-to-speech (tier A output). Unavailable unless the admin mapped a speech model. */
export async function speak(text: string, ctx: CallContext): Promise<SpeakResult> {
  const s = await provider.resolveSpeaker(ctx.userId)
  if (!s) return fail({ kind: "unavailable", message: "No speech model is configured.", reason: "no_speech_model" })
  const budget = await checkBudgets({ userId: ctx.userId, jobId: ctx.jobId })
  if (budget) return fail(budget, EMPTY_USAGE, s.ref)
  try {
    const r = await runAi(
      { userId: ctx.userId, model: s.ref, feature: "speech", operation: "ai_generate", moduleId: ctx.moduleId, jobId: ctx.jobId, audit: false },
      () => s.run(text)
    )
    return { ok: true, audio: r.audio, mediaType: r.mediaType, model: s.ref, usage: addUsage(EMPTY_USAGE, { ...r.aiUsage, calls: 1 }) }
  } catch (error) {
    return fail(classifyError(error), addUsage(EMPTY_USAGE, { calls: 1 }), s.ref)
  }
}

export type { SchemaInput }
