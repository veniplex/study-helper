/**
 * Chunker v2: turns ordered extraction segments into retrieval chunks of
 * roughly 200 to 500 tokens (spec 2, item 2). Pure and deterministic.
 *
 * Contract
 * - A chunk never spans two segments (pages, slides, notes blocks, sections),
 *   except where one paragraph runs over a segment boundary
 *   (`Segment.continuesPrevious`) or where consecutive transcript segments are
 *   packed together. Heading changes always start a new chunk, because the
 *   extractors emit one segment per heading section.
 * - Inside a segment the text is cut at paragraph, then sentence, then word
 *   boundaries (code and tables at line boundaries). Only a single unit that is
 *   longer than the hard maximum is cut at word or character level.
 * - A run longer than the maximum is divided into equally sized chunks rather
 *   than "max, max, tiny rest", and consecutive chunks of the same run overlap
 *   by at most one short unit. Overlap never crosses a segment boundary.
 * - Every non-whitespace character of every segment ends up in at least one
 *   chunk (overlap duplicates, nothing is dropped).
 * - `chunkIndex` is dense and starts at 0; the same input gives the same output.
 */
import { makeLocator, type ChunkLocator } from "@/lib/model"
import type { Chunk, Segment } from "./types"

/** Version of the chunking rules. Stored in the sidecar so a job can tell old from new. */
export const CHUNKER_VERSION = 2

export const CHUNK_MIN_TOKENS = 200
export const CHUNK_TARGET_TOKENS = 400
export const CHUNK_MAX_TOKENS = 500
/** A trailing unit is repeated at the start of the next chunk only if this small. */
export const CHUNK_OVERLAP_MAX_TOKENS = 60

const CJK = /[぀-ヿ㐀-鿿가-힯]/g

/** Cheap token estimate: 4 characters per token, one token per CJK character. */
export function estimateTokens(text: string): number {
  if (!text) return 0
  const cjk = text.match(CJK)?.length ?? 0
  return cjk + Math.ceil((text.length - cjk) / 4)
}

type Span = { text: string; start: number; end: number }

type Unit = {
  text: string
  /** Separator that goes before this unit when it follows another in a chunk. */
  sep: string
  segStart: number
  segEnd: number
  /** May join the previous unit in one chunk although it is in another segment. */
  joinPrev: boolean
  loc: ChunkLocator | null
  tokens: number
}

// ------------------------------------------------------------------ splitting

const ABBREVIATIONS = new Set(
  [
    "z.b", "d.h", "u.a", "u.u", "z.t", "i.d.r", "bzw", "ca", "vgl", "usw", "etc", "evtl", "ggf",
    "inkl", "bspw", "abb", "tab", "nr", "kap", "dr", "prof", "hrsg", "bd", "s", "fig", "eq", "e.g",
    "i.e", "cf", "vs", "al", "approx", "resp", "mr", "mrs", "ms", "st", "no", "vol", "sec", "ch",
  ].map((s) => s.toLowerCase())
)

function endsWithAbbreviation(prefix: string): boolean {
  const token = /(\S+)$/.exec(prefix)?.[1]?.toLowerCase()
  if (!token || !token.endsWith(".")) return false
  const bare = token.replace(/^[("„“‚‘«\[]+/, "").slice(0, -1)
  if (!bare) return false
  if (ABBREVIATIONS.has(bare)) return true
  if (/^\p{L}$/u.test(bare)) return true // initials: "J."
  if (/^\d+$/.test(bare)) return true // ordinals / list numbers: "2."
  if (/^(\p{L}\.)+\p{L}$/u.test(bare)) return true // "z.B.", "d.h."
  return false
}

/** Sentence spans with offsets into `text`. German abbreviations do not split. */
export function splitSentences(text: string): Span[] {
  const spans: Span[] = []
  const re = /([.!?…]+["”’»)\]]*)(\s+)(?=["„“‚‘«(\[]?[A-ZÄÖÜ0-9])/g
  let start = 0
  let m: RegExpExecArray | null
  while ((m = re.exec(text)) !== null) {
    const end = m.index + m[1]!.length
    const punct = m[1]!
    if (punct === "." && endsWithAbbreviation(text.slice(start, end))) continue
    const piece = text.slice(start, end)
    if (piece.trim()) spans.push({ text: piece.trim(), start: start + (piece.length - piece.trimStart().length), end })
    start = m.index + m[0].length
  }
  const tail = text.slice(start)
  if (tail.trim()) {
    spans.push({
      text: tail.trim(),
      start: start + (tail.length - tail.trimStart().length),
      end: text.length,
    })
  }
  return spans
}

/** Paragraph spans (blank-line separated) with offsets into `text`. */
function splitParagraphs(text: string): Span[] {
  const spans: Span[] = []
  const re = /\n[ \t]*(?:\n[ \t]*)+/g
  let start = 0
  const push = (from: number, to: number) => {
    const raw = text.slice(from, to)
    const trimmed = raw.trim()
    if (!trimmed) return
    const lead = raw.length - raw.trimStart().length
    spans.push({ text: trimmed, start: from + lead, end: from + lead + trimmed.length })
  }
  let m: RegExpExecArray | null
  while ((m = re.exec(text)) !== null) {
    push(start, m.index)
    start = m.index + m[0].length
  }
  push(start, text.length)
  return spans
}

/** Line spans (non-blank lines) with 0-based line index. */
function splitLines(text: string): Array<Span & { line: number }> {
  const out: Array<Span & { line: number }> = []
  let offset = 0
  text.split("\n").forEach((raw, line) => {
    const t = raw.replace(/\s+$/, "")
    if (t.trim()) out.push({ text: t, start: offset, end: offset + t.length, line })
    offset += raw.length + 1
  })
  return out
}

/** Cuts `text` into pieces of at most `CHUNK_MAX_TOKENS`, at whitespace where possible. */
function hardSplit(text: string): string[] {
  const pieces: string[] = []
  let rest = text.trim()
  while (estimateTokens(rest) > CHUNK_MAX_TOKENS) {
    let limit = CHUNK_MAX_TOKENS * 4
    let cut = rest.slice(0, limit)
    while (estimateTokens(cut) > CHUNK_MAX_TOKENS && limit > 8) {
      limit = Math.floor(limit * 0.8)
      cut = rest.slice(0, limit)
    }
    const ws = cut.search(/\s\S*$/)
    if (ws > limit * 0.5) cut = cut.slice(0, ws)
    pieces.push(cut.trim())
    rest = rest.slice(cut.length).trim()
  }
  if (rest) pieces.push(rest)
  return pieces.filter(Boolean)
}

// ------------------------------------------------------------------ locators

function isCustomLabel(l: ChunkLocator): boolean {
  return l.label.startsWith("¶")
}

/** The smallest locator covering all given ones (same kind), with a rebuilt label. */
export function mergeLocators(locs: Array<ChunkLocator | null>): ChunkLocator | null {
  const real = locs.filter((l): l is ChunkLocator => l != null)
  const first = real[0]
  if (!first) return null
  const same = real.filter((l) => l.kind === first.kind)
  let start = Infinity
  let end = -Infinity
  for (const l of same) {
    start = Math.min(start, l.start)
    end = Math.max(end, l.end ?? l.start)
  }
  if (same.every((l) => l.start === start && (l.end ?? l.start) === end)) return first
  if (isCustomLabel(first)) {
    return end === start
      ? { kind: first.kind, start, label: `¶ ${start}` }
      : { kind: first.kind, start, end, label: `¶ ${start}–${end}` }
  }
  return makeLocator(first.kind, start, end === start ? undefined : end)
}

/** Maps a character offset in `text` to a 0-based line number. */
function lineCounter(text: string): (offset: number) => number {
  const breaks: number[] = []
  for (let i = text.indexOf("\n"); i >= 0; i = text.indexOf("\n", i + 1)) breaks.push(i)
  return (offset) => {
    let lo = 0
    let hi = breaks.length
    while (lo < hi) {
      const mid = (lo + hi) >> 1
      if (breaks[mid]! < offset) lo = mid + 1
      else hi = mid
    }
    return lo
  }
}

// ------------------------------------------------------------------ units

const TEXTUAL = new Set(["text", "notes", "transcript", "image"])

function normalizeProse(s: string): string {
  return s.replace(/[ \t]+/g, " ").replace(/ ?\n ?/g, " ").trim()
}

function normalizeLine(s: string): string {
  return s.replace(/\s+$/, "")
}

function mkUnit(
  text: string,
  sep: string,
  seg: number,
  loc: ChunkLocator | null,
  extra: Partial<Pick<Unit, "segEnd" | "joinPrev">> = {}
): Unit {
  return {
    text,
    sep,
    segStart: seg,
    segEnd: extra.segEnd ?? seg,
    joinPrev: extra.joinPrev ?? false,
    loc,
    tokens: estimateTokens(text),
  }
}

/** Line-based segments (code, tables): one unit per non-blank line. */
function lineUnits(seg: Segment, idx: number): Unit[] {
  const units: Unit[] = []
  const base = seg.lineBase
  for (const ln of splitLines(seg.text)) {
    const loc =
      base != null && seg.locator?.kind === "line"
        ? makeLocator("line", base + ln.line)
        : seg.locator
    const text = normalizeLine(ln.text)
    const pieces = estimateTokens(text) > CHUNK_MAX_TOKENS ? hardSplit(text) : [text]
    for (const piece of pieces) units.push(mkUnit(piece, "\n", idx, loc))
  }
  return units
}

/** Splits one over-long paragraph: lines first, then sentences, then words. */
function splitOversizeParagraph(
  para: Span,
  seg: number,
  locFor: (start: number, end: number) => ChunkLocator | null
): Unit[] {
  const units: Unit[] = []
  const lines = para.text.includes("\n") ? splitLines(para.text) : []
  const parts =
    lines.length > 1
      ? lines.map((l) => ({
          text: l.text,
          start: para.start + l.start,
          end: para.start + l.end,
          sep: "\n",
        }))
      : [{ text: para.text, start: para.start, end: para.end, sep: " " }]
  for (const part of parts) {
    const sentences =
      estimateTokens(part.text) > CHUNK_MAX_TOKENS
        ? splitSentences(part.text).map((s) => ({
            text: s.text,
            start: part.start + s.start,
            end: part.start + s.end,
          }))
        : [{ text: part.text, start: part.start, end: part.end }]
    sentences.forEach((s, i) => {
      const text = normalizeProse(s.text)
      const pieces = estimateTokens(text) > CHUNK_MAX_TOKENS ? hardSplit(text) : [text]
      pieces.forEach((piece, j) => {
        units.push(mkUnit(piece, i === 0 && j === 0 ? part.sep : " ", seg, locFor(s.start, s.end)))
      })
    })
  }
  return units
}

type Para = Span & { seg: number }

/** Units of one paragraph. A fitting paragraph is a single unit. */
function paragraphUnits(
  para: Para,
  locFor: (start: number, end: number) => ChunkLocator | null
): Unit[] {
  const text = normalizeProse(para.text)
  if (estimateTokens(text) <= CHUNK_MAX_TOKENS) {
    return [mkUnit(text, "\n\n", para.seg, locFor(para.start, para.end))]
  }
  const units = splitOversizeParagraph(para, para.seg, locFor)
  if (units[0]) units[0].sep = "\n\n"
  return units
}

function textual(seg: Segment): boolean {
  return TEXTUAL.has(seg.kind)
}

/** Builds the ordered unit list for all segments. */
function buildUnits(segments: Segment[]): Unit[] {
  const norm = segments.map((s) => ({ ...s, text: s.text.replace(/\r\n?/g, "\n") }))
  const paras: Span[][] = norm.map((s) => (textual(s) ? splitParagraphs(s.text) : []))
  const locFns = norm.map((s) => {
    if (!textual(s) || s.lineBase == null || s.locator?.kind !== "line") {
      return () => s.locator
    }
    const lineOf = lineCounter(s.text)
    const base = s.lineBase
    return (start: number, end: number) =>
      makeLocator("line", base + lineOf(start), base + lineOf(Math.max(start, end - 1)))
  })

  const consumedFirst = new Set<number>()
  const units: Unit[] = []

  for (let i = 0; i < norm.length; i++) {
    const seg = norm[i]!
    if (!seg.text.trim()) continue

    if (!textual(seg)) {
      const lu = lineUnits(seg, i)
      if (lu[0]) lu[0].sep = "\n"
      // Transcript-like linking does not apply to code/tables.
      units.push(...lu)
      continue
    }

    const own = paras[i]!
    const startIdx = consumedFirst.has(i) ? 1 : 0
    const next = norm[i + 1]
    const mergeNext =
      next != null &&
      next.continuesPrevious === true &&
      textual(next) &&
      own.length - startIdx >= 1 &&
      (paras[i + 1]?.length ?? 0) > 0
    const endIdx = mergeNext ? own.length - 1 : own.length

    const segUnits: Unit[] = []
    for (let p = startIdx; p < endIdx; p++) {
      segUnits.push(...paragraphUnits({ ...own[p]!, seg: i }, locFns[i]!))
    }
    if (mergeNext) {
      const a = own[own.length - 1]!
      const b = paras[i + 1]![0]!
      consumedFirst.add(i + 1)
      segUnits.push(...mergedUnits(norm, i, a, b, locFns))
    }

    // Consecutive transcript blocks are allowed to pack together.
    const prev = norm[i - 1]
    const linkedTranscript = prev?.kind === "transcript" && seg.kind === "transcript"
    if (segUnits[0] && startIdx === 0 && linkedTranscript) segUnits[0].joinPrev = true
    if (segUnits[0]) segUnits[0].sep = !units.length ? "" : linkedTranscript ? " " : "\n\n"
    units.push(...segUnits)
  }
  return units
}

/** Units for a paragraph that runs from the end of segment `i` into segment `i + 1`. */
function mergedUnits(
  norm: Segment[],
  i: number,
  a: Span,
  b: Span,
  locFns: Array<(start: number, end: number) => ChunkLocator | null>
): Unit[] {
  const aText = normalizeProse(a.text)
  const bText = normalizeProse(b.text)
  const joined = `${aText} ${bText}`
  const boundary = aText.length
  const locA = locFns[i]!(a.start, a.end)
  const locB = locFns[i + 1]!(b.start, b.end)

  if (estimateTokens(joined) <= CHUNK_MAX_TOKENS) {
    const u = mkUnit(joined, "\n\n", i, mergeLocators([locA, locB]), { segEnd: i + 1 })
    return [u]
  }
  const sentences = splitSentences(joined)
  const units: Unit[] = []
  sentences.forEach((s, k) => {
    const startsInA = s.start < boundary
    const endsInA = s.end <= boundary
    const pieces = estimateTokens(s.text) > CHUNK_MAX_TOKENS ? hardSplit(s.text) : [s.text]
    pieces.forEach((piece, j) => {
      const seg = startsInA ? i : i + 1
      const segEnd = endsInA ? i : i + 1
      const loc = startsInA && !endsInA ? mergeLocators([locA, locB]) : startsInA ? locA : locB
      // The first unit in segment B may share a chunk with the last one in A.
      const prev = units[units.length - 1]
      const joinPrev = prev != null && prev.segEnd !== seg
      units.push(
        mkUnit(piece, k === 0 && j === 0 ? "\n\n" : " ", seg, loc, { segEnd, joinPrev })
      )
    })
  })
  return units
}

// ------------------------------------------------------------------ packing

function runsOf(units: Unit[]): Unit[][] {
  const runs: Unit[][] = []
  let cur: Unit[] = []
  for (const u of units) {
    const prev = cur[cur.length - 1]
    if (prev && u.segStart !== prev.segEnd && !u.joinPrev) {
      runs.push(cur)
      cur = []
    }
    cur.push(u)
  }
  if (cur.length) runs.push(cur)
  return runs
}

function tokensOf(units: Unit[]): number {
  let n = 0
  for (const u of units) n += u.tokens
  return n
}

/** Splits one run into chunk groups of roughly equal size, with small overlap. */
function packRun(run: Unit[]): Unit[][] {
  const total = tokensOf(run)
  if (total <= CHUNK_MAX_TOKENS) return [run]

  const k = Math.ceil(total / CHUNK_TARGET_TOKENS)
  const goal = total / k
  const groups: Unit[][] = []
  let cur: Unit[] = []
  let curTokens = 0
  let carried = 0

  for (const u of run) {
    if (cur.length > carried && (curTokens >= goal || curTokens + u.tokens > CHUNK_MAX_TOKENS)) {
      groups.push(cur)
      const last = cur[cur.length - 1]!
      const overlap =
        cur.length > 1 &&
        last.tokens <= CHUNK_OVERLAP_MAX_TOKENS &&
        last.tokens + u.tokens <= CHUNK_MAX_TOKENS
      cur = overlap ? [last] : []
      carried = cur.length
      curTokens = tokensOf(cur)
    }
    cur.push(u)
    curTokens += u.tokens
  }
  if (cur.length > carried) groups.push(cur)

  // A small remainder joins the previous chunk when both fit within the maximum.
  if (groups.length > 1) {
    const last = groups[groups.length - 1]!
    const prev = groups[groups.length - 2]!
    const fresh = last.slice(last[0] === prev[prev.length - 1] ? 1 : 0)
    if (tokensOf(fresh) < CHUNK_MIN_TOKENS && tokensOf(prev) + tokensOf(fresh) <= CHUNK_MAX_TOKENS) {
      groups.splice(groups.length - 2, 2, [...prev, ...fresh])
    }
  }
  return groups
}

function contentOf(group: Unit[]): string {
  let out = ""
  group.forEach((u, i) => {
    out += i === 0 ? u.text : u.sep + u.text
  })
  return out
}

/** Chunks ordered segments. See the module comment for the guarantees. */
export function chunkSegments(segments: Segment[]): Chunk[] {
  const units = buildUnits(segments)
  const chunks: Chunk[] = []
  for (const run of runsOf(units)) {
    for (const group of packRun(run)) {
      const content = contentOf(group).trim()
      if (!content) continue
      const first = group[0]!
      const heading = segments[first.segStart]?.headingPath ?? []
      let lo = Infinity
      let hi = -Infinity
      for (const u of group) {
        lo = Math.min(lo, u.segStart)
        hi = Math.max(hi, u.segEnd)
      }
      chunks.push({
        chunkIndex: chunks.length,
        content,
        locator: mergeLocators(group.map((u) => u.loc)),
        headingPath: [...heading],
        segmentRange: [lo, hi],
      })
    }
  }
  return chunks
}

/** Plain-text view of segments (what is written to the `.txt` next to the sidecar). */
export function segmentsToText(segments: Segment[]): string {
  let out = ""
  segments.forEach((s, i) => {
    const text = s.text.trim()
    if (!text) return
    const prev = segments[i - 1]
    const sep =
      !out ? "" : prev && prev.kind === "transcript" && s.kind === "transcript" ? " " : "\n\n"
    out += sep + text
  })
  return out
}
