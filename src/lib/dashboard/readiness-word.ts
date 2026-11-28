import type { TopicState } from "@/components/bento/data"

/**
 * Maps a 0 to 100 preparedness (quiz results and card progress) onto the design system's
 * mastery words: solid from 70, shaky from 40, weak below, new without any data. The word
 * is what the learner reads; the shape of the marker repeats it. Pure, see readiness-word.test.ts.
 */
export function readinessState(preparedness: number | null): TopicState {
  if (preparedness == null) return "new"
  if (preparedness >= 70) return "solid"
  if (preparedness >= 40) return "shaky"
  return "weak"
}
