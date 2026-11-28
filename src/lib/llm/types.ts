import type { z } from "zod"
import type { AiFunctionId } from "@/lib/model"

/** Tier S = small/local/cheap model, tier L = strong model (spec 4, 8.3). */
export type Tier = "S" | "L"

export type LlmMessage = { role: "user" | "assistant"; content: string }

/** An image for tier-V calls: raw bytes, base64, a data URL or an http(s) URL. */
export type ImageRef = { data: Uint8Array | string; mediaType?: string }

export type JsonSchemaObject = Record<string, unknown>

/** A zod schema (preferred) or a plain JSON Schema object. */
export type SchemaInput<T = unknown> = z.ZodType<T> | JsonSchemaObject

export type LlmUsage = {
  inputTokens: number
  outputTokens: number
  totalTokens: number
  /** Number of provider calls (a repair call makes it 2). */
  calls: number
}

export const EMPTY_USAGE: LlmUsage = { inputTokens: 0, outputTokens: 0, totalTokens: 0, calls: 0 }

export type Capabilities = {
  jsonSchema: boolean
  vision: boolean
  audioIn: boolean
  audioOut: boolean
  contextTokens: number
}
export type Capability = Exclude<keyof Capabilities, "contextTokens">

/** Typed gateway failure kinds (spec section 2: the app must work without a model). */
export type GatewayErrorKind =
  | "unavailable"
  | "rate_limited"
  | "budget_exceeded"
  | "invalid_output"
  | "refused"

export type GatewayError = {
  kind: GatewayErrorKind
  message: string
  /** Machine-readable detail, e.g. "no_model", "capability:vision", "budget:daily". */
  reason?: string
  /** budget_exceeded: which budget tripped. */
  scope?: "monthly" | "daily" | "job"
  /** rate_limited: provider hint. */
  retryAfterMs?: number
  /** invalid_output: validation messages of the last attempt. */
  issues?: string[]
}

export type CacheMode = "use" | "bypass" | "off"

export type GenerateRequest<T = unknown> = {
  functionId: AiFunctionId
  tier: Tier
  system: string
  messages: LlmMessage[]
  /** Structured output: zod schema or JSON Schema. */
  schema?: SchemaInput<T>
  images?: ImageRef[]
  temperature?: number
  maxOutputTokens?: number
  userId: string
  moduleId?: string | null
  jobId?: string | null
  /** Version of the prompt files used (from the prompt loader). */
  promptVersion?: string
  /**
   * "use" (read + write the cache), "bypass" (skip the read, refresh the entry —
   * regeneration) or "off". Default: "use" for temperature <= 0.3 (or unset),
   * "off" above that, because high-temperature output is meant to vary.
   */
  cache?: CacheMode
  /** Replaces the default key input (system+messages+schema), e.g. rubric+answer. */
  cacheKeyInput?: unknown
  /** The per-prompt data nonce (see untrusted.ts) — normalised out of the cache key. */
  dataNonce?: string
  signal?: AbortSignal
}

export type GenerateOk<T = unknown> = {
  ok: true
  json?: T
  text?: string
  usage: LlmUsage
  /** "providerId:modelId" */
  model: string
  promptVersion?: string
  cached: boolean
}

export type GenerateFail = {
  ok: false
  error: GatewayError
  /** Tokens consumed before the failure (repair attempts included). */
  usage: LlmUsage
  model?: string
}

export type GenerateResult<T = unknown> = GenerateOk<T> | GenerateFail

export type AudioRef = { data: Uint8Array; mediaType?: string }
export type Transcript = { text: string; model: string }
export type SpeechResult = { audio: Uint8Array; mediaType: string; model: string }

export class LlmError extends Error {
  constructor(public readonly error: GatewayError) {
    super(`${error.kind}: ${error.message}`)
    this.name = "LlmError"
  }
}

/** Unwraps a result, throwing {@link LlmError} on failure (for callers with no fallback). */
export function unwrap<T>(result: GenerateResult<T>): GenerateOk<T> {
  if (!result.ok) throw new LlmError(result.error)
  return result
}

export function addUsage(a: LlmUsage, b: Partial<LlmUsage>): LlmUsage {
  const inputTokens = a.inputTokens + (b.inputTokens ?? 0)
  const outputTokens = a.outputTokens + (b.outputTokens ?? 0)
  return {
    inputTokens,
    outputTokens,
    totalTokens: inputTokens + outputTokens,
    calls: a.calls + (b.calls ?? 0),
  }
}
