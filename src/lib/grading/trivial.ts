import { normalizeForEvidence } from "./evidence"

/**
 * Answers that are graded in code without a model call (all criteria
 * `missing`): nothing written, too little to grade, "I don't know", or the
 * question copied back. Saves tokens and removes a way to get points by
 * echoing the prompt.
 */

export type TrivialReason = "empty" | "too_short" | "no_answer" | "copy_of_question"

/** Fewer letters/digits than this cannot answer a rubric. */
export const MIN_ANSWER_CHARS = 2

const NO_ANSWER = [
  "idk",
  "i dont know",
  "i don't know",
  "dont know",
  "no idea",
  "not sure",
  "pass",
  "keine ahnung",
  "weiss nicht",
  "weiß nicht",
  "ich weiss nicht",
  "ich weiß nicht",
  "keine idee",
  "je ne sais pas",
  "no se",
  "no sé",
  "non so",
]

const tokens = (s: string) =>
  normalizeForEvidence(s)
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .split(/\s+/)
    .filter(Boolean)

/** Share of the answer's words that already appear in the prompt. */
function overlapWithPrompt(answer: string, prompt: string): { share: number; words: number } {
  const a = tokens(answer)
  if (a.length === 0) return { share: 0, words: 0 }
  const p = new Set(tokens(prompt))
  return { share: a.filter((t) => p.has(t)).length / a.length, words: a.length }
}

export function detectTrivialAnswer(answer: string, prompt: string): TrivialReason | null {
  const trimmed = answer.trim()
  if (trimmed === "") return "empty"
  const letters = trimmed.replace(/[^\p{L}\p{N}]/gu, "")
  if (letters.length < MIN_ANSWER_CHARS) return "too_short"
  const norm = normalizeForEvidence(trimmed).replace(/[.!?\s]+$/g, "")
  if (NO_ANSWER.includes(norm)) return "no_answer"
  const { share, words } = overlapWithPrompt(trimmed, prompt)
  if (words >= 3 && share >= 0.9) return "copy_of_question"
  return null
}
