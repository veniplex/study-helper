/**
 * Verification of quotes (7.3: "`evidence` must be a literal quote from the
 * learner's answer for `met` and `partly`; the server verifies the quote
 * exists"). The comparison is literal after whitespace and case
 * normalisation (plus NFC and typographic quotes/dashes), nothing fuzzier: a
 * model that paraphrases its evidence has not quoted.
 */

const QUOTE_CHARS = /[‘’‚‛′´`]/g
const DQUOTE_CHARS = /[“”„‟″«»]/g
const DASH_CHARS = /[‐-―−]/g

export function normalizeForEvidence(s: string): string {
  return s
    .normalize("NFC")
    .replace(QUOTE_CHARS, "'")
    .replace(DQUOTE_CHARS, '"')
    .replace(DASH_CHARS, "-")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase()
}

/** Quote marks and ellipsis a model tends to wrap around a quote. */
function unwrapQuote(evidence: string): string {
  let e = evidence.trim()
  e = e.replace(/^[\s"'“„«‘]+/, "").replace(/[\s"'”»’]+$/, "")
  e = e.replace(/^(\.{3}|…)\s*/, "").replace(/\s*(\.{3}|…)$/, "")
  return e.trim()
}

/** Shortest quote that counts as evidence. */
export const MIN_EVIDENCE_CHARS = 3

/** True when `evidence` occurs literally (modulo whitespace and case) in `answer`. */
export function evidenceInAnswer(answer: string, evidence: string | null | undefined): boolean {
  if (!evidence) return false
  const quote = normalizeForEvidence(unwrapQuote(evidence))
  if (quote.length < MIN_EVIDENCE_CHARS) return false
  return normalizeForEvidence(answer).includes(quote)
}

/** The evidence as it should be stored: the model's text without wrapping quote marks. */
export function cleanEvidence(evidence: string): string {
  return unwrapQuote(evidence).replace(/\s+/g, " ")
}
