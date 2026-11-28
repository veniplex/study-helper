import type { AiProvider } from "@/lib/settings"
import type { AiFunctionId } from "@/lib/model"
import type { Capabilities, Capability, GatewayError, Tier } from "./types"

/**
 * Capability rules (pure). What a model can do is inferred from the provider
 * type and model id — there is no probing call. Providers whose OpenAI-compatible
 * endpoint may or may not support JSON Schema mode (Ollama, generic gateways)
 * are treated as "no native schema": the gateway then prompts for JSON, parses,
 * validates and repairs once, which works everywhere.
 */

type ModelTraits = Pick<Capabilities, "jsonSchema" | "vision" | "contextTokens">

const VISION_MODEL_HINT =
  /vision|llava|pixtral|minicpm-v|gemma-?3|qwen.*vl|llama-?3\.2-(11|90)b|gpt-4o|gpt-4\.1|gpt-5|claude|gemini|mistral-(medium|large|small)-(3|latest)/i

export function modelTraits(type: AiProvider["type"], modelId: string): ModelTraits {
  switch (type) {
    case "anthropic":
      return { jsonSchema: true, vision: true, contextTokens: 200_000 }
    case "openai":
      return { jsonSchema: true, vision: VISION_MODEL_HINT.test(modelId), contextTokens: /gpt-4-turbo|gpt-4o|gpt-4\.1|gpt-5|o\d/.test(modelId) ? 128_000 : 16_000 }
    case "google":
      return { jsonSchema: true, vision: true, contextTokens: 1_000_000 }
    case "mistral":
      return { jsonSchema: true, vision: /pixtral|medium|large/i.test(modelId), contextTokens: 128_000 }
    case "groq":
      return { jsonSchema: false, vision: /vision|llama-4/i.test(modelId), contextTokens: 128_000 }
    case "ollama":
      return { jsonSchema: false, vision: VISION_MODEL_HINT.test(modelId), contextTokens: 8_192 }
    case "openai-compatible":
      return { jsonSchema: false, vision: VISION_MODEL_HINT.test(modelId), contextTokens: 32_000 }
  }
}

export function hasCapability(caps: Capabilities, capability: Capability): boolean {
  return caps[capability]
}

/**
 * Declares that a function needs capabilities (spec 4.5 last bullet). Returns
 * null when all are present, otherwise a typed `unavailable` error naming the
 * first missing one so the caller can fall back (e.g. F16 to text).
 */
export function requireCapability(caps: Capabilities, ...needs: Capability[]): GatewayError | null {
  const missing = needs.find((n) => !caps[n])
  if (!missing) return null
  return {
    kind: "unavailable",
    message: `This function needs a model with ${missing} support, which is not configured.`,
    reason: `capability:${missing}`,
  }
}

/** Runs `run` when the capability is there, `fallback` otherwise. */
export async function withCapability<T>(
  caps: Capabilities,
  need: Capability,
  run: () => Promise<T>,
  fallback: () => Promise<T> | T
): Promise<T> {
  return hasCapability(caps, need) ? run() : fallback()
}

/** Per-function declaration (spec section 4 tables): minimum tier and needed capabilities. */
export const FUNCTION_REQUIREMENTS: Record<AiFunctionId, { tier: Tier | null; needs: Capability[] }> = {
  F01: { tier: null, needs: [] }, // vision/audio only for scans and recordings, handled per input
  F02: { tier: "L", needs: [] },
  F03: { tier: "L", needs: [] },
  F04: { tier: "S", needs: [] },
  F05: { tier: "L", needs: [] },
  F06: { tier: "S", needs: [] },
  F07: { tier: "L", needs: [] },
  F08: { tier: "L", needs: [] },
  F09: { tier: "S", needs: [] },
  F10: { tier: "S", needs: [] },
  F11: { tier: "S", needs: [] },
  F12: { tier: "S", needs: [] },
  F13: { tier: "L", needs: [] },
  F14: { tier: "L", needs: [] },
  F15: { tier: "L", needs: [] },
  F16: { tier: "L", needs: [] }, // audio is optional: text fallback
  F17: { tier: "L", needs: [] },
  F18: { tier: "L", needs: [] },
  F19: { tier: "S", needs: [] },
  F20: { tier: "S", needs: [] },
}
