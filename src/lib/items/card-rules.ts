import { z } from "zod"
import { countWords } from "@/lib/luf"
import type { Notation } from "@/lib/model"
import { CARD_TYPES, type GeneratedCardPayload } from "./types"

/**
 * Card checks, all in code (concept 4.2 F06 rules): stage 1 (schema and limits)
 * and stage 3 (atomicity heuristics). The heuristics are deliberately cheap and
 * language-light: they catch the clear violations (yes/no fronts, enumerations
 * beyond five, several questions in one card, the answer in the question), the
 * model prompt does the rest.
 */

export const CARD_LIMITS = {
  frontChars: 300,
  backChars: 500,
  frontWords: 45,
  backWords: 60,
  maxListEntries: 5,
  maxSentencesBack: 3,
} as const

export const cardPayloadSchema = z.object({
  front: z.string().trim().min(3).max(CARD_LIMITS.frontChars),
  back: z.string().trim().min(1).max(CARD_LIMITS.backChars),
  cardType: z.enum(CARD_TYPES),
})

export type CardIssue = { code: string; message: string }

export function checkCardSchema(payload: unknown): { ok: true; card: Pick<GeneratedCardPayload, "front" | "back" | "cardType"> } | { ok: false; issues: CardIssue[] } {
  const r = cardPayloadSchema.safeParse(payload)
  if (r.success) return { ok: true, card: r.data }
  return {
    ok: false,
    issues: r.error.issues.map((i) => ({ code: i.code === "too_big" ? "limit_exceeded" : "schema_invalid", message: `${i.path.join(".") || "card"}: ${i.message}` })),
  }
}

// ---- yes/no ---------------------------------------------------------------------------

/** Answers that make a card a yes/no card, in the languages the app ships plus the common European ones. */
const YES_NO_ANSWERS = new Set([
  "yes", "no", "true", "false", "ja", "nein", "oui", "non", "si", "sí", "sim", "nao", "não", "ja.", "nein.",
  "wahr", "falsch", "richtig", "vrai", "faux", "verdadero", "falso", "vero", "falso", "waar", "onwaar",
])
/** Auxiliary verbs that open a yes/no question (inverted word order). */
const YES_NO_OPENERS =
  /^(is|are|was|were|do|does|did|can|could|will|would|should|shall|has|have|had|may|might|must|ist|sind|war|waren|hat|haben|hatte|kann|können|koennen|darf|muss|müssen|soll|sollen|gibt|wird|werden|est-ce|est|sont|peut|a-t-il|es|son|puede|hay|è|sono|può|ha|is het|zijn|kan|heeft)\b/i
const WH_WORDS =
  /\b(what|which|who|whom|whose|when|where|why|how|wie|was|welche[rsmn]?|wer|wen|wem|wessen|wann|wo|warum|weshalb|wieso|woher|wohin|womit|wodurch|quel|quelle|quels|quelles|qui|quand|où|pourquoi|comment|que|qué|cuál|cuáles|quién|cuándo|dónde|por qué|cómo|quale|quali|chi|quando|dove|perché|come|wat|welk|welke|wie|waarom|hoe)\b/i

export function isYesNoCard(front: string, back: string): boolean {
  const answer = back.trim().toLowerCase().replace(/[.!\s]+$/g, "")
  if (YES_NO_ANSWERS.has(answer)) return true
  // "Yes, because ..." is still a yes/no card; "No change" is a real answer.
  if (/^(yes|no|ja|nein|oui|non|true|false|wahr|falsch)\s*[,;:!]/i.test(back.trim())) return true
  const f = front.trim()
  if (!f.endsWith("?")) return false
  if (!YES_NO_OPENERS.test(f)) return false
  // "Does X or Y ...?" and wh-questions that happen to start with an auxiliary are real questions.
  if (WH_WORDS.test(f) && !/^(is|are|was|were|do|does|did|can|could|will|would|should|has|have|had)\s+(it|this|that|there)\b/i.test(f)) return false
  if (/\b(or|oder|ou|o|of)\b/i.test(f)) return false
  return true
}

// ---- lists ----------------------------------------------------------------------------

/** Entries of an enumerated back: bullet or numbered lines, or many short comma/semicolon parts. */
export function listEntries(back: string): number {
  const lines = back.split(/\r?\n/).filter((l) => l.trim() !== "")
  const bullets = lines.filter((l) => /^\s*([-*•]|\d+[.)])\s+/.test(l)).length
  if (bullets >= 2) return bullets
  const parts = back.split(/[;,\n]|\s+und\s+|\s+and\s+/i).map((p) => p.trim()).filter(Boolean)
  const shortParts = parts.length >= 4 && parts.every((p) => countWords(p) <= 5)
  return shortParts ? parts.length : 0
}

function sentenceCount(text: string): number {
  return (text.match(/[.!?](?=\s|$)/g) ?? []).length || 1
}

const normalise = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim()

const LATEX_RE = /\$[^$\n]*\\[A-Za-z]+[^$\n]*\$|\\\(|\\\[/

/**
 * Stage 3 for a card: atomicity and form. Returns one issue per violation, each
 * with a message the repair prompt can quote.
 */
export function checkCardRules(
  card: { front: string; back: string },
  opts: { notations?: readonly Notation[] } = {}
): CardIssue[] {
  const out: CardIssue[] = []
  const { front, back } = card
  if (countWords(front) > CARD_LIMITS.frontWords) out.push({ code: "front_too_long", message: `the front has more than ${CARD_LIMITS.frontWords} words; ask one short question` })
  if (countWords(back) > CARD_LIMITS.backWords) out.push({ code: "back_too_long", message: `the back has more than ${CARD_LIMITS.backWords} words; split the idea into several cards` })
  if (sentenceCount(back) > CARD_LIMITS.maxSentencesBack) out.push({ code: "back_too_many_sentences", message: `the back has more than ${CARD_LIMITS.maxSentencesBack} sentences; one card holds one idea` })
  if ((front.match(/\?/g) ?? []).length > 1) out.push({ code: "several_questions", message: "the front asks more than one question; one question per card" })
  if (isYesNoCard(front, back)) out.push({ code: "yes_no", message: "the front is a yes-or-no question; ask for the fact itself" })
  const entries = listEntries(back)
  if (entries > CARD_LIMITS.maxListEntries) out.push({ code: "list_too_long", message: `the back lists ${entries} entries; a card lists at most ${CARD_LIMITS.maxListEntries}, split it into several cards` })
  const nf = normalise(front)
  const nb = normalise(back)
  if (nb === nf) out.push({ code: "front_equals_back", message: "front and back are the same" })
  else if (nb.length >= 8 && nf.includes(nb) && !/_{2,}|\[\.{3}\]|\.\.\./.test(front)) out.push({ code: "answer_in_front", message: "the front already contains the answer" })
  if (!opts.notations?.includes("latex") && (LATEX_RE.test(front) || LATEX_RE.test(back))) out.push({ code: "latex_not_enabled", message: "LaTeX is not enabled for this course; write the formula in plain text" })
  if (/<\/?[a-z][^>]*>/i.test(front + back)) out.push({ code: "html", message: "no HTML; use the Markdown subset" })
  return out
}
