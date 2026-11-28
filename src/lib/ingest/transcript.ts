import { makeLocator } from "@/lib/model"
import type { Segment } from "./types"

/** What a speech-to-text call returned, reduced to what ingestion needs. */
export type TranscriptInput = {
  text: string
  segments?: ReadonlyArray<{ text: string; startSecond: number; endSecond: number }>
}

const round = (s: number) => Math.round(Math.max(0, s) * 10) / 10

/**
 * Timestamped `transcript` segments from a provider's segment list. Without
 * segments (providers that return only text) the whole transcript is one
 * segment with an unknown locator, which is the 1.x behaviour.
 */
export function transcriptSegments(result: TranscriptInput): Segment[] {
  const timed = (result.segments ?? []).filter(
    (s) => s.text.trim() && Number.isFinite(s.startSecond) && Number.isFinite(s.endSecond)
  )
  if (timed.length === 0) {
    const text = result.text.trim()
    return text ? [{ text, kind: "transcript", locator: null }] : []
  }
  return timed.map((s) => {
    const start = round(s.startSecond)
    const end = Math.max(start, round(s.endSecond))
    return {
      text: s.text.trim(),
      kind: "transcript" as const,
      locator: makeLocator("timestamp", start, end > start ? end : undefined),
    }
  })
}
