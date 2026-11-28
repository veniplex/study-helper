import type { FsrsRatingName } from "@/lib/model"

/**
 * From a free-recall check (F14) or an explain-it check (F15) to attempts on
 * knowledge elements. Rules (concept 7.4 is silent on these checks):
 *
 * F14, per knowledge element of the topic:
 * - covered, content correct: one attempt scored 1/1 on the first try, which
 *   7.4 maps to `good`. An unprompted recall without cues is at least as
 *   strong evidence as a correct first answer to a question; it is never
 *   `easy` (only the learner sets that, on cards).
 * - wrong (the dump states the element contradicting the sources): one attempt
 *   scored 0/1, which maps to `again`, like a wrong answer after all attempts.
 * - missed: NO attempt and no rating. Leaving something out of a brain dump
 *   is not a wrong answer (time, fatigue, scope), so the schedule is not
 *   punished; the element is listed so the UI can offer practice on it.
 * - One unscored attempt on the topic itself keeps the whole check as history.
 *
 * F15, one element: key points of the element are judged covered / partly /
 * missing / wrong; score = share of key points (covered 1, partly 0.5),
 * capped below the 80 % `good` line when any key point is wrong, on a 0-100
 * scale so 7.4's thresholds apply unchanged: >= 80 `good`, 50-79 `hard`,
 * otherwise `again`.
 */

export type RecallStatus = "covered" | "wrong" | "missed"

export type RecallAttemptPlan = { elementId: string; score: 0 | 1; maxScore: 1; rating: FsrsRatingName }

export function recallAttemptPlan(
  statuses: readonly { elementId: string; status: RecallStatus }[]
): RecallAttemptPlan[] {
  const plan: RecallAttemptPlan[] = []
  for (const s of statuses) {
    if (s.status === "covered") plan.push({ elementId: s.elementId, score: 1, maxScore: 1, rating: "good" })
    else if (s.status === "wrong") plan.push({ elementId: s.elementId, score: 0, maxScore: 1, rating: "again" })
  }
  return plan
}

export type KeyPointStatus = "covered" | "partly" | "missing" | "wrong"

/** Largest score share a response with a wrong key point can reach (below the 80 % `good` line). */
export const WRONG_POINT_CAP = 0.79

/** F15: score on a 0-100 scale from the judged key points. */
export function explainScore(statuses: readonly KeyPointStatus[]): { score: number; maxScore: 100 } {
  if (statuses.length === 0) return { score: 0, maxScore: 100 }
  const sum = statuses.reduce((s, k) => s + (k === "covered" ? 1 : k === "partly" ? 0.5 : 0), 0)
  let share = sum / statuses.length
  if (statuses.includes("wrong")) share = Math.min(share, WRONG_POINT_CAP)
  return { score: Math.round(share * 100), maxScore: 100 }
}
