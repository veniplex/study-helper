import "server-only"
import { resolveModelPreference } from "@/lib/ai/registry"
import { getSetting } from "@/lib/settings"
import { isSmallModelMode, resolveTierRef, type TierResolution } from "./tier-resolution"
import type { Tier } from "./types"

export { isSmallModelMode, resolveTierRef, SMALL_MODEL_UNIT_PATTERNS } from "./tier-resolution"
export type { TierResolution } from "./tier-resolution"

/** The model a tier resolves to for this user (BYOK precedence preserved), or null. */
export async function resolveTierModel(tier: Tier, userId: string): Promise<TierResolution | null> {
  const [ai, legacy] = await Promise.all([getSetting("ai"), resolveModelPreference(userId)])
  return resolveTierRef(ai, tier, legacy)
}

/** True when only tier S is configured (spec 8.3 small-model mode). */
export async function inSmallModelMode(): Promise<boolean> {
  return isSmallModelMode(await getSetting("ai"))
}
