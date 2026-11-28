import "server-only"
import {
  embedMany,
  experimental_generateSpeech as generateSpeech,
  experimental_transcribe as transcribe,
  generateObject,
  generateText,
  jsonSchema,
  NoObjectGeneratedError,
  stepCountIs,
  streamText,
  type EmbeddingModel,
  type ModelMessage,
  type ToolSet,
  type UIMessageChunk,
  type SpeechModel,
  type TranscriptionModel,
} from "ai"
import {
  describeModelRef,
  getEmbeddingModel,
  getLanguageModel,
  getSpeechModel,
  getTranscriptionModel,
} from "@/lib/ai/registry"
import { getSetting } from "@/lib/settings"
import { isZodSchema } from "./schema"
import type { AudioRef, ImageRef, LlmMessage, SchemaInput } from "./types"
import { modelTraits } from "./capabilities"

/**
 * The only module of the gateway that talks to the AI SDK and the provider
 * registry. Everything above it (tiers, budgets, cache, repair, accounting) is
 * provider-free, and tests mock this module.
 */

export type ModelCall = {
  /** "providerId:modelId" */
  ref: string
  userId: string
  system: string
  messages: LlmMessage[]
  images?: ImageRef[]
  temperature?: number
  maxOutputTokens?: number
  signal?: AbortSignal
}

export type ModelCallResult = {
  text: string
  /** Set by the structured (native) call when the provider returned a valid object. */
  object?: unknown
  /** The structured call produced output that failed the provider-side parse. */
  parseFailed?: boolean
  usage: unknown
  finishReason?: string
}

function toModelMessages(messages: LlmMessage[], images?: ImageRef[]): ModelMessage[] {
  const out = messages.map((m) => ({ role: m.role, content: m.content }) as ModelMessage)
  if (images && images.length > 0) {
    let idx = -1
    for (let i = out.length - 1; i >= 0; i--) {
      if (out[i]!.role === "user") {
        idx = i
        break
      }
    }
    if (idx >= 0) {
      const text = messages[idx]!.content
      out[idx] = {
        role: "user",
        content: [
          { type: "text", text },
          ...images.map((img) => ({
            type: "image" as const,
            image: img.data,
            ...(img.mediaType ? { mediaType: img.mediaType } : {}),
          })),
        ],
      } as ModelMessage
    }
  }
  return out
}

export async function callText(args: ModelCall): Promise<ModelCallResult> {
  const model = await getLanguageModel(args.ref, args.userId)
  const result = await generateText({
    model,
    system: args.system,
    messages: toModelMessages(args.messages, args.images),
    temperature: args.temperature,
    maxOutputTokens: args.maxOutputTokens,
    abortSignal: args.signal,
  })
  return { text: result.text, usage: result.usage, finishReason: result.finishReason }
}

/** Native structured output (provider JSON Schema mode via the SDK). */
export async function callStructured(
  args: ModelCall & { schema: SchemaInput }
): Promise<ModelCallResult> {
  const model = await getLanguageModel(args.ref, args.userId)
  try {
    // The SDK's overloads are keyed on the schema type; ours is decided at runtime.
    const result = (await generateObject({
      model,
      schema: isZodSchema(args.schema) ? args.schema : jsonSchema(args.schema),
      system: args.system,
      messages: toModelMessages(args.messages, args.images),
      temperature: args.temperature,
      maxOutputTokens: args.maxOutputTokens,
      abortSignal: args.signal,
    } as never)) as { object: unknown; usage: unknown; finishReason?: string }
    return {
      text: JSON.stringify(result.object),
      object: result.object,
      usage: result.usage,
      finishReason: result.finishReason,
    }
  } catch (error) {
    if (NoObjectGeneratedError.isInstance(error)) {
      // Let the gateway run its single repair call; the usage is still billed.
      return {
        text: error.text ?? "",
        parseFailed: true,
        usage: error.usage,
        finishReason: error.finishReason,
      }
    }
    throw error
  }
}

export async function callEmbed(args: {
  ref: string
  userId: string
  texts: string[]
}): Promise<{ embeddings: number[][]; usage: unknown }> {
  const model: EmbeddingModel = await getEmbeddingModel(args.ref, args.userId)
  const result = await embedMany({ model, values: args.texts })
  return { embeddings: result.embeddings, usage: result.usage }
}

export async function resolveTranscriber(
  userId: string
): Promise<{ ref: string; run: (audio: AudioRef) => Promise<{ text: string; usage: unknown }> } | null> {
  const t = await getTranscriptionModel(userId)
  if (!t) return null
  return {
    ref: t.ref,
    run: async (audio) => {
      const result = await transcribe({ model: t.model as TranscriptionModel, audio: audio.data })
      return { text: result.text, usage: undefined }
    },
  }
}

export async function resolveSpeaker(
  userId: string
): Promise<{
  ref: string
  run: (text: string) => Promise<{ audio: Uint8Array; mediaType: string; usage: unknown }>
} | null> {
  const s = await getSpeechModel(userId)
  if (!s) return null
  return {
    ref: s.ref,
    run: async (text) => {
      const result = await generateSpeech({ model: s.model as SpeechModel, text })
      return {
        audio: result.audio.uint8Array,
        mediaType: result.audio.mediaType,
        usage: { inputTokens: Math.ceil(text.length / 4) },
      }
    },
  }
}

/** Static traits of the model behind a ref (provider type + model id). */
export async function traitsForRef(ref: string) {
  const described = await describeModelRef(ref)
  if (!described) return null
  return modelTraits(described.provider.type, described.modelId)
}

/** True when an admin transcription mapping or a capable provider exists. */
export async function hasTranscriber(userId: string): Promise<boolean> {
  return (await getTranscriptionModel(userId)) !== null
}

export async function hasSpeaker(userId: string): Promise<boolean> {
  return (await getSpeechModel(userId)) !== null
}

export async function embeddingRef(): Promise<string | null> {
  const ai = await getSetting("ai")
  return ai?.defaultEmbeddingModel ?? null
}

// ---- Streaming ---------------------------------------------------------------------

export type StreamCall = {
  ref: string
  userId: string
  system: string
  messages: ModelMessage[]
  tools?: ToolSet
  maxSteps?: number
  temperature?: number
  maxOutputTokens?: number
  signal?: AbortSignal
  /** Called once with the usage of the whole run when it ends normally. */
  onFinish: (usage: unknown) => void
  /** Called once with the usage of the finished steps when the run was aborted. */
  onAbort: (usage: unknown) => void
  /** Called with the provider error (the stream carries it to the client as an error chunk). */
  onError: (error: unknown) => void
}

export type StreamHandle = {
  toUIMessageStream: (opts?: {
    messageMetadata?: (options: { part: { type: string } }) => unknown
    sendStart?: boolean
    sendFinish?: boolean
  }) => ReadableStream<UIMessageChunk>
  /** Drains the stream server side, so persistence and accounting finish even when the client left. */
  consumeStream: () => Promise<void>
}

/** A streamed, tool-capable model run (the AI SDK stays behind this module, tests replace it). */
export async function callStream(args: StreamCall): Promise<StreamHandle> {
  const model = await getLanguageModel(args.ref, args.userId)
  const result = streamText({
    model,
    system: args.system,
    messages: args.messages,
    ...(args.tools ? { tools: args.tools } : {}),
    stopWhen: stepCountIs(args.maxSteps ?? 1),
    temperature: args.temperature,
    maxOutputTokens: args.maxOutputTokens,
    abortSignal: args.signal,
    onFinish: ({ totalUsage }) => args.onFinish(totalUsage),
    onAbort: ({ steps }) => {
      const sum = { inputTokens: 0, outputTokens: 0 }
      for (const s of steps) {
        const u = (s as { usage?: { inputTokens?: number; outputTokens?: number } }).usage
        sum.inputTokens += u?.inputTokens ?? 0
        sum.outputTokens += u?.outputTokens ?? 0
      }
      args.onAbort(sum)
    },
    onError: ({ error }) => args.onError(error),
  })
  return {
    toUIMessageStream: (opts) => result.toUIMessageStream(opts as never) as ReadableStream<UIMessageChunk>,
    consumeStream: () => Promise.resolve(result.consumeStream()),
  }
}
