import { estimateTokens } from "@/lib/ai/generation/budget"
import type { Capabilities, Tier } from "./types"

/**
 * Context budget (spec 8.3): trims retrieved chunks, given in relevance order,
 * so prompt + chunks + output fit the model's context window. The token estimate
 * is the app's existing heuristic (~4 chars per token).
 */

export type FitOptions = {
  /** Context window of the target model (see `capabilities().contextTokens`). */
  contextTokens: number
  /** Tokens to keep free for system prompt, task text and the model's output. */
  reserveTokens: number
  /** Fraction of the usable window to fill; the estimator is rough. Default 0.9. */
  safety?: number
}

export type FitResult<T> = {
  chunks: T[]
  /** Chunks that did not fit, in original order. */
  dropped: T[]
  usedTokens: number
  /** True when the first chunk alone exceeded the budget and was cut. */
  truncated: boolean
}

export function fitChunks<T extends { text: string }>(chunks: T[], opts: FitOptions): FitResult<T> {
  const budget = Math.max(0, Math.floor((opts.contextTokens - opts.reserveTokens) * (opts.safety ?? 0.9)))
  const kept: T[] = []
  const dropped: T[] = []
  let used = 0
  let truncated = false
  for (let i = 0; i < chunks.length; i++) {
    const chunk = chunks[i]!
    const cost = estimateTokens(chunk.text)
    if (used + cost <= budget) {
      kept.push(chunk)
      used += cost
      continue
    }
    if (kept.length === 0 && budget > 0) {
      // Even the best chunk is too big: keep a prefix rather than nothing.
      kept.push({ ...chunk, text: chunk.text.slice(0, budget * 4) })
      used = budget
      truncated = true
      dropped.push(...chunks.slice(i + 1))
      return { chunks: kept, dropped, usedTokens: used, truncated }
    }
    // Relevance order: everything after the first miss is less relevant, so stop.
    dropped.push(...chunks.slice(i))
    break
  }
  return { chunks: kept, dropped, usedTokens: used, truncated }
}

/** Tier-based variant of {@link fitChunks}: looks up the context window of the tier's model. */
export async function fitChunksForTier<T extends { text: string }>(
  chunks: T[],
  opts: {
    tier: Tier
    userId: string
    reserveTokens: number
    safety?: number
    capabilities?: (tier: Tier, userId: string) => Promise<Capabilities>
  }
): Promise<FitResult<T>> {
  const lookup = opts.capabilities ?? (await import("./gateway")).capabilities
  const caps = await lookup(opts.tier, opts.userId)
  return fitChunks(chunks, {
    contextTokens: caps.contextTokens,
    reserveTokens: opts.reserveTokens,
    safety: opts.safety,
  })
}
