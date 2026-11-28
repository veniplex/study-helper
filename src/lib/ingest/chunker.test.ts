import { describe, expect, it } from "vitest"
import { makeLocator } from "@/lib/model"
import {
  CHUNK_MAX_TOKENS,
  CHUNK_MIN_TOKENS,
  chunkSegments,
  estimateTokens,
  segmentsToText,
  splitSentences,
} from "./chunker"
import type { Segment } from "./types"

/** Deterministic prose: numbered sentences of ~12 words each. */
function prose(sentences: number, tag = "S"): string {
  const out: string[] = []
  for (let i = 1; i <= sentences; i++) {
    out.push(`${tag}${i} explains one more detail of the topic with some ordinary words.`)
  }
  return out.join(" ")
}

const words = (s: string) => s.split(/\s+/).filter(Boolean)

/**
 * Walks the chunks in order and checks that, apart from overlap at the start of
 * a chunk, they partition the source words exactly. Proves "every character is
 * covered" and "overlap is only a repeated prefix".
 */
function expectCovers(segments: Segment[], chunks: { content: string }[]) {
  const source = segments.flatMap((s) => words(s.text))
  let p = 0
  for (const chunk of chunks) {
    const w = words(chunk.content)
    let overlap = 0
    for (let o = Math.min(w.length, p); o >= 0; o--) {
      if (w.slice(0, o).join(" ") === source.slice(p - o, p).join(" ")) {
        overlap = o
        break
      }
    }
    const fresh = w.slice(overlap)
    expect(fresh.join(" ")).toBe(source.slice(p, p + fresh.length).join(" "))
    p += fresh.length
  }
  expect(p).toBe(source.length)
}

describe("estimateTokens", () => {
  it("is about four characters per token and one per CJK character", () => {
    expect(estimateTokens("")).toBe(0)
    expect(estimateTokens("abcdefgh")).toBe(2)
    expect(estimateTokens("日本語")).toBe(3)
  })
})

describe("splitSentences", () => {
  it("splits at sentence ends but not after German abbreviations or ordinals", () => {
    const text = "Das ist z. B. ein Test. Siehe Abb. 3 und Kap. 2 Dann folgt die 2. Ableitung. Ende!"
    expect(splitSentences(text).map((s) => s.text)).toEqual([
      "Das ist z. B. ein Test.",
      "Siehe Abb. 3 und Kap. 2 Dann folgt die 2. Ableitung.",
      "Ende!",
    ])
  })

  it("keeps offsets into the original text", () => {
    const text = "One sentence. Two sentence."
    for (const s of splitSentences(text)) expect(text.slice(s.start, s.end)).toBe(s.text)
  })
})

describe("chunkSegments", () => {
  it("returns nothing for empty input", () => {
    expect(chunkSegments([])).toEqual([])
    expect(chunkSegments([{ text: "  \n ", kind: "text", locator: null }])).toEqual([])
  })

  it("keeps a short segment as one chunk with its locator and heading path", () => {
    const loc = makeLocator("slide", 4)
    const chunks = chunkSegments([
      { text: "Title\n\nOne bullet.", kind: "text", locator: loc, headingPath: ["Title"] },
    ])
    expect(chunks).toHaveLength(1)
    expect(chunks[0]).toMatchObject({
      chunkIndex: 0,
      content: "Title\n\nOne bullet.",
      locator: loc,
      headingPath: ["Title"],
      segmentRange: [0, 0],
    })
  })

  it("never lets a chunk span pages, slides or notes blocks", () => {
    const segments: Segment[] = [
      { text: prose(5, "A"), kind: "text", locator: makeLocator("page", 1) },
      { text: prose(5, "B"), kind: "text", locator: makeLocator("page", 2) },
      { text: "Speaker notes here.", kind: "notes", locator: makeLocator("page", 2) },
    ]
    const chunks = chunkSegments(segments)
    expect(chunks).toHaveLength(3)
    expect(chunks.map((c) => c.segmentRange)).toEqual([
      [0, 0],
      [1, 1],
      [2, 2],
    ])
    expect(chunks.map((c) => c.locator?.label)).toEqual(["p. 1", "p. 2", "p. 2"])
    expectCovers(segments, chunks)
  })

  it("splits a long segment into equal chunks within the size bounds, with small overlap", () => {
    const segments: Segment[] = [
      { text: prose(120), kind: "text", locator: makeLocator("page", 3), headingPath: ["A", "B"] },
    ]
    const chunks = chunkSegments(segments)
    expect(chunks.length).toBeGreaterThan(2)
    for (const c of chunks) {
      expect(estimateTokens(c.content)).toBeLessThanOrEqual(CHUNK_MAX_TOKENS)
      expect(estimateTokens(c.content)).toBeGreaterThanOrEqual(CHUNK_MIN_TOKENS)
      expect(c.locator?.label).toBe("p. 3")
      expect(c.headingPath).toEqual(["A", "B"])
    }
    expect(chunks.map((c) => c.chunkIndex)).toEqual(chunks.map((_, i) => i))
    // Consecutive chunks share at most one sentence.
    for (let i = 1; i < chunks.length; i++) {
      const prevSentences = splitSentences(chunks[i - 1]!.content).map((s) => s.text)
      const sentences = splitSentences(chunks[i]!.content).map((s) => s.text)
      const shared = sentences.filter((s) => prevSentences.includes(s))
      expect(shared.length).toBeLessThanOrEqual(1)
    }
    expectCovers(segments, chunks)
  })

  it("lets one paragraph span a page break and reports a range locator", () => {
    const segments: Segment[] = [
      { text: "First paragraph.\n\nThe sentence is broken and the", kind: "text", locator: makeLocator("page", 2) },
      {
        text: "rest continues here. Then a new sentence.",
        kind: "text",
        locator: makeLocator("page", 3),
        continuesPrevious: true,
      },
    ]
    const chunks = chunkSegments(segments)
    // Segment 0 ends in the merged paragraph, so the page-2 text before it is its own run piece
    // joined with the merged paragraph into ONE chunk spanning both pages.
    expect(chunks).toHaveLength(1)
    expect(chunks[0]!.segmentRange).toEqual([0, 1])
    expect(chunks[0]!.locator).toMatchObject({ kind: "page", start: 2, end: 3, label: "pp. 2–3" })
    expect(chunks[0]!.content).toContain("the rest continues here.")
    expectCovers(segments, chunks)
  })

  it("does not merge pages when the second page does not continue", () => {
    const chunks = chunkSegments([
      { text: "Ends without a period and", kind: "text", locator: makeLocator("page", 1) },
      { text: "starts lower case.", kind: "text", locator: makeLocator("page", 2) },
    ])
    expect(chunks).toHaveLength(2)
  })

  it("splits a long continued paragraph at sentence level across the boundary", () => {
    const a = prose(60, "A").replace(/\.$/, "") // last sentence left open
    const segments: Segment[] = [
      { text: a, kind: "text", locator: makeLocator("page", 1) },
      { text: `${prose(60, "B")}`, kind: "text", locator: makeLocator("page", 2), continuesPrevious: true },
    ]
    const chunks = chunkSegments(segments)
    for (const c of chunks) expect(estimateTokens(c.content)).toBeLessThanOrEqual(CHUNK_MAX_TOKENS)
    // Exactly one chunk may cover both pages (the one around the boundary).
    expect(chunks.filter((c) => c.segmentRange[0] !== c.segmentRange[1]).length).toBeLessThanOrEqual(1)
    expectCovers(segments, chunks)
  })

  it("packs consecutive transcript segments into range-timestamp chunks", () => {
    const segments: Segment[] = Array.from({ length: 40 }, (_, i) => ({
      text: `Utterance ${i + 1} says something that is long enough to matter a little.`,
      kind: "transcript" as const,
      locator: makeLocator("timestamp", i * 10, i * 10 + 9),
    }))
    const chunks = chunkSegments(segments)
    expect(chunks.length).toBeGreaterThanOrEqual(1)
    expect(chunks[0]!.locator).toMatchObject({ kind: "timestamp", start: 0 })
    expect(chunks[0]!.locator!.end).toBeGreaterThan(30)
    expect(chunks[0]!.locator!.label).toMatch(/^0:00–\d+:\d{2}$/)
    for (const c of chunks) expect(estimateTokens(c.content)).toBeLessThanOrEqual(CHUNK_MAX_TOKENS)
  })

  it("keeps an unknown locator unknown", () => {
    const chunks = chunkSegments([{ text: prose(3), kind: "transcript", locator: null }])
    expect(chunks[0]!.locator).toBeNull()
  })

  it("gives line-based segments exact per-chunk line ranges", () => {
    const lines = Array.from({ length: 300 }, (_, i) => `line number ${i + 1} of the file with filler text`)
    const segments: Segment[] = [
      { text: lines.join("\n"), kind: "code", locator: makeLocator("line", 11, 310), lineBase: 11 },
    ]
    const chunks = chunkSegments(segments)
    expect(chunks.length).toBeGreaterThan(1)
    expect(chunks[0]!.locator).toMatchObject({ kind: "line", start: 11 })
    const last = chunks[chunks.length - 1]!
    expect(last.locator!.end).toBe(310)
    for (const c of chunks) {
      // The first and last line named by the locator are the first and last lines of the content.
      const cl = c.content.split("\n")
      const first = Number(/line number (\d+)/.exec(cl[0]!)![1])
      const lastN = Number(/line number (\d+)/.exec(cl[cl.length - 1]!)![1])
      expect(c.locator!.start).toBe(first + 10)
      expect(c.locator!.end ?? c.locator!.start).toBe(lastN + 10)
    }
  })

  it("maps prose paragraphs of a Markdown section to their own lines", () => {
    const text = ["# Title", "", "First paragraph.", "", "Second paragraph."].join("\n")
    const chunks = chunkSegments([
      { text, kind: "text", locator: makeLocator("line", 5, 9), lineBase: 5, headingPath: ["Title"] },
    ])
    expect(chunks).toHaveLength(1)
    expect(chunks[0]!.locator).toMatchObject({ kind: "line", start: 5, end: 9 })
  })

  it("hard-splits a single oversized token run without losing characters", () => {
    const blob = "x".repeat(10_000)
    const segments: Segment[] = [{ text: blob, kind: "text", locator: makeLocator("page", 1) }]
    const chunks = chunkSegments(segments)
    expect(chunks.length).toBeGreaterThan(4)
    for (const c of chunks) expect(estimateTokens(c.content)).toBeLessThanOrEqual(CHUNK_MAX_TOKENS)
    expect(chunks.map((c) => c.content).join("")).toBe(blob)
  })

  it("is deterministic", () => {
    const segments: Segment[] = [
      { text: prose(80, "A"), kind: "text", locator: makeLocator("page", 1) },
      { text: prose(80, "B"), kind: "text", locator: makeLocator("page", 2) },
    ]
    expect(chunkSegments(segments)).toEqual(chunkSegments(segments))
  })

  it("covers every word across many random-ish segment shapes", () => {
    const segments: Segment[] = []
    for (let i = 0; i < 25; i++) {
      const n = (i * 7) % 45 + 1
      segments.push({
        text: `${prose(n, `P${i}_`)}\n\nSecond block ${i}. ${prose(i % 4 + 1, `Q${i}_`)}`,
        kind: i % 6 === 5 ? "notes" : "text",
        locator: makeLocator("slide", i + 1),
        headingPath: [`H${Math.floor(i / 5)}`],
      })
    }
    const chunks = chunkSegments(segments)
    for (const c of chunks) {
      expect(estimateTokens(c.content)).toBeLessThanOrEqual(CHUNK_MAX_TOKENS)
      expect(c.segmentRange[0]).toBe(c.segmentRange[1])
    }
    expectCovers(segments, chunks)
  })
})

describe("segmentsToText", () => {
  it("joins segments with blank lines and transcript blocks with spaces", () => {
    expect(
      segmentsToText([
        { text: "A", kind: "text", locator: null },
        { text: "B", kind: "text", locator: null },
        { text: "t1", kind: "transcript", locator: null },
        { text: "t2", kind: "transcript", locator: null },
      ])
    ).toBe("A\n\nB\n\nt1 t2")
  })
})
