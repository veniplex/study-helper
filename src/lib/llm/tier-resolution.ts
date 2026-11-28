import type { AiSettings } from "@/lib/settings"
import type { Tier } from "./types"

/** Pure part of the gateway's tier resolution (no DB, safe in client code). */

type Providers = Pick<AiSettings, "providers">["providers"]
type TierSettings = { providers: Providers; tiers?: { S?: string; L?: string }; defaultModel?: string }

/** What the user's own choice + the admin default resolve to today (1.x behaviour). */
export type LegacyModel = { ref: string | null; explicit: boolean }

export type TierResolution = {
  ref: string
  /** Where the answer came from. */
  source: "tier" | "legacy" | "other-tier" | "fallback"
}

/** True when "providerId:modelId" names a configured provider that lists the model. */
export function isKnownModelRef(providers: Providers, ref: string | undefined): ref is string {
  if (!ref) return false
  const idx = ref.indexOf(":")
  if (idx < 1) return false
  const provider = providers.find((p) => p.id === ref.slice(0, idx))
  return Boolean(provider && provider.models.includes(ref.slice(idx + 1)))
}

/**
 * Resolves a tier to a model ref.
 *
 * Order for tier L: admin `tiers.L` → the user's preferred model / admin
 * `defaultModel` (the 1.x chain, when explicit) → `tiers.S` (small-model mode) →
 * the first configured model. Tier S mirrors it with the tiers swapped.
 *
 * An explicit tier mapping outranks the user's preferred model: the admin
 * chose it deliberately for that class of work (typically cost). Without a
 * mapping the user's preference keeps its 1.x precedence, so a 1.x setting
 * with one chat model resolves both tiers exactly as before. BYOK keys are not
 * part of this decision — they are looked up per provider afterwards and
 * apply to whichever model the tier resolved to.
 */
export function resolveTierRef(
  ai: TierSettings | null,
  tier: Tier,
  legacy: LegacyModel
): TierResolution | null {
  const providers = ai?.providers ?? []
  const own = ai?.tiers?.[tier]
  const other = ai?.tiers?.[tier === "S" ? "L" : "S"]
  if (isKnownModelRef(providers, own)) return { ref: own, source: "tier" }
  if (legacy.ref && legacy.explicit) return { ref: legacy.ref, source: "legacy" }
  if (isKnownModelRef(providers, other)) return { ref: other, source: "other-tier" }
  if (legacy.ref) return { ref: legacy.ref, source: "fallback" }
  return null
}

/**
 * Small-model mode (spec 8.3): only tier S is configured — no tier L and no
 * admin default model to stand in for it.
 */
export function isSmallModelMode(ai: TierSettings | null): boolean {
  if (!ai) return false
  const providers = ai.providers
  const hasS = isKnownModelRef(providers, ai.tiers?.S)
  const hasL = isKnownModelRef(providers, ai.tiers?.L)
  const hasDefault = isKnownModelRef(providers, ai.defaultModel)
  return hasS && !hasL && !hasDefault
}

/** F08 unit patterns allowed in small-model mode (spec 8.3). */
export const SMALL_MODEL_UNIT_PATTERNS = [
  "sort_and_classify",
  "predict_reveal",
  "worked_example",
] as const
