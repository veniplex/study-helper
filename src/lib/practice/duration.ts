/**
 * Time estimate per Today entry (pure, see duration.test.ts).
 *
 * Heuristic, in order:
 * 1. The item's own history: median `attempt.duration_ms` of the learner's
 *    attempts on that item, when there are ≥ OWN_MIN_SAMPLES of them.
 * 2. The learner's history for that kind (card / question / unit block):
 *    median over the last 90 days, when there are ≥ KIND_MIN_SAMPLES.
 * 3. A default per kind: card 20 s (the 1.x SECONDS_PER_CARD), question
 *    45 s, unit block 60 s; a planned new element 120 s; a planned unit its
 *    `estimated_minutes`, else 10 min.
 * Samples outside (0, 10 min] are ignored (an idle tab is not study time);
 * medians, not means, so one long pause does not skew the estimate. Results
 * are clamped to a per-kind range.
 */
export type EntryKind = "card" | "question" | "unit_block"

export const DEFAULT_SECONDS: Record<EntryKind, number> = { card: 20, question: 45, unit_block: 60 }
export const CLAMP_SECONDS: Record<EntryKind, [number, number]> = {
  card: [5, 120],
  question: [10, 300],
  unit_block: [10, 600],
}
export const NEW_ELEMENT_SECONDS = 120
export const NEW_UNIT_SECONDS = 10 * 60
export const OWN_MIN_SAMPLES = 3
export const KIND_MIN_SAMPLES = 5
export const MAX_SAMPLE_MS = 10 * 60_000

export type DurationStat = { medianMs: number; samples: number }

/** Median of the valid samples, for callers that have raw values. */
export function medianDuration(samplesMs: readonly (number | null)[]): DurationStat | null {
  const valid = samplesMs
    .filter((x): x is number => x != null && x > 0 && x <= MAX_SAMPLE_MS)
    .sort((a, b) => a - b)
  if (valid.length === 0) return null
  const mid = Math.floor(valid.length / 2)
  const medianMs = valid.length % 2 ? valid[mid]! : (valid[mid - 1]! + valid[mid]!) / 2
  return { medianMs, samples: valid.length }
}

export function estimateSeconds(
  kind: EntryKind,
  own?: DurationStat | null,
  ofKind?: DurationStat | null
): number {
  const [lo, hi] = CLAMP_SECONDS[kind]
  const pick =
    own && own.samples >= OWN_MIN_SAMPLES
      ? own.medianMs / 1000
      : ofKind && ofKind.samples >= KIND_MIN_SAMPLES
        ? ofKind.medianMs / 1000
        : DEFAULT_SECONDS[kind]
  return Math.round(Math.min(hi, Math.max(lo, pick)))
}
