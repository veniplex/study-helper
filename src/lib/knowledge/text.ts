/**
 * Small, language-agnostic text helpers of the knowledge package. Pure (no DB,
 * no server-only), so unit tests and the eval script can use them directly.
 * Nothing here knows a subject or a language: tokens are Unicode letters and
 * numbers, and "stems" are plain prefixes, which is crude but good enough to
 * compare a statement with the text it was taken from.
 */

/** Normalised key for comparing titles (case, punctuation and spacing do not matter). */
export function normalizeTitleKey(title: string): string {
  return title
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .slice(0, 200)
}

/** Lowercase, strip diacritics, so "Übung" and "ubung" compare equal. */
function fold(text: string): string {
  return text.normalize("NFKD").replace(/\p{M}+/gu, "").toLowerCase()
}

const CJK = /[぀-ヿ㐀-䶿一-鿿가-힯]/u

/** Words of a text: letter/number runs; CJK runs become character bigrams. */
export function words(text: string): string[] {
  const out: string[] = []
  for (const run of fold(text).match(/[\p{L}\p{N}]+(?:[.,][\p{N}]+)*/gu) ?? []) {
    if (CJK.test(run)) {
      const chars = [...run]
      if (chars.length === 1) out.push(run)
      for (let i = 0; i + 1 < chars.length; i++) out.push(chars[i]! + chars[i + 1]!)
    } else out.push(run)
  }
  return out
}

/** Number of words in a text, for effort and thinness estimates. */
export function wordCount(text: string): number {
  return words(text).length
}

const STEM_LENGTH = 5
const MIN_WORD_LENGTH = 4

function isNumeric(word: string): boolean {
  return /^\p{N}+(?:[.,]\p{N}+)*$/u.test(word)
}

/** Decimal comma and point compare equal: "3,5" and "3.5". */
function numberKey(word: string): string {
  return word.replace(",", ".")
}

/** Significant stems: words of at least four characters, cut to five. Numbers are separate. */
function stems(text: string): Set<string> {
  const set = new Set<string>()
  for (const w of words(text)) {
    if (isNumeric(w)) continue
    if ([...w].length >= MIN_WORD_LENGTH || CJK.test(w)) set.add([...w].slice(0, STEM_LENGTH).join(""))
  }
  return set
}

function numbers(text: string): Set<string> {
  const set = new Set<string>()
  for (const w of words(text)) if (isNumeric(w)) set.add(numberKey(w))
  return set
}

export type SupportCheck = {
  /** Share of the statement's significant stems that occur in the cited text (0..1). */
  overlap: number
  /** Numbers in the statement that the cited text does not contain. */
  missingNumbers: string[]
  /** Statement stems checked (0 = nothing to compare, treated as unsupported). */
  stemCount: number
}

/**
 * Cheap lexical pre-check that a statement is supported by the chunks it cites:
 * how much of its vocabulary appears in them, and whether every number in it
 * does (an invented figure is the most common fabrication). It rejects clear
 * inventions; whether the statement really follows from the text is the
 * grounding check's job.
 */
export function lexicalSupport(statement: string, citedTexts: string[]): SupportCheck {
  const cited = citedTexts.join("\n")
  const want = stems(statement)
  const have = stems(cited)
  let hit = 0
  for (const s of want) if (have.has(s)) hit++
  const haveNumbers = numbers(cited)
  const missingNumbers = [...numbers(statement)].filter((n) => !haveNumbers.has(n))
  return {
    overlap: want.size === 0 ? 0 : hit / want.size,
    missingNumbers,
    stemCount: want.size,
  }
}

/** Default acceptance threshold of the lexical pre-check. */
export const MIN_LEXICAL_OVERLAP = 0.5

export function passesLexicalSupport(check: SupportCheck, min = MIN_LEXICAL_OVERLAP): boolean {
  return check.stemCount > 0 && check.overlap >= min && check.missingNumbers.length === 0
}

/** Cosine similarity of two vectors (0 when either has no length). */
export function cosine(a: number[], b: number[]): number {
  let dot = 0
  let na = 0
  let nb = 0
  const n = Math.min(a.length, b.length)
  for (let i = 0; i < n; i++) {
    dot += a[i]! * b[i]!
    na += a[i]! * a[i]!
    nb += b[i]! * b[i]!
  }
  return na === 0 || nb === 0 ? 0 : dot / (Math.sqrt(na) * Math.sqrt(nb))
}
