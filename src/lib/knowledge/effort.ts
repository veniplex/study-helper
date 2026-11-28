/**
 * Deterministic first effort estimate per topic (F02 output; F19 refines it
 * later from the knowledge elements and the learner's pace).
 *
 * Method, from the word count W of the topic's chunks:
 *
 *   learn       = round5( W / 200 words per minute reading speed x 3 )
 *                 (studying actively takes about three times the reading time)
 *   consolidate = round5( learn x 0.4 )   (spaced retrieval rounds)
 *   simulate    = round5( learn x 0.25 )  (exam-like practice)
 *
 * Each is at least 5 minutes for a topic that has any material, and 0 for none.
 * The numbers are deliberately plain: they only have to be consistent so the
 * plan can distribute them, and they are replaced once F19 has data.
 */

export type Effort = { learn: number; consolidate: number; simulate: number }

const READING_WPM = 200
const STUDY_FACTOR = 3
const CONSOLIDATE_SHARE = 0.4
const SIMULATE_SHARE = 0.25
const STEP = 5

function round5(minutes: number): number {
  return Math.max(STEP, Math.round(minutes / STEP) * STEP)
}

export function estimateEffort(wordCount: number): Effort {
  if (wordCount <= 0) return { learn: 0, consolidate: 0, simulate: 0 }
  const learn = round5((wordCount / READING_WPM) * STUDY_FACTOR)
  return {
    learn,
    consolidate: round5(learn * CONSOLIDATE_SHARE),
    simulate: round5(learn * SIMULATE_SHARE),
  }
}

/** A topic with fewer words than this is `thin` (too little material to build on). */
export const THIN_TOPIC_WORDS = 80
