import { makeLocator } from "@/lib/model"
import { extOf } from "@/lib/ai/filetypes"
import type { Segment, SegmentKind } from "./types"

export type TextStrategy = "markdown" | "plain" | "table" | "code"

/** Markdown gets heading sections, .txt/.rst are prose, CSV/TSV are tables, the rest is code. */
export function textStrategy(name: string): TextStrategy {
  const ext = extOf(name)
  if (ext === ".md" || ext === ".markdown") return "markdown"
  if (ext === ".txt" || ext === ".rst") return "plain"
  if (ext === ".csv" || ext === ".tsv") return "table"
  return "code"
}

type Section = { level: number; title: string; start: number; end: number }

const ATX = /^ {0,3}(#{1,6})[ \t]+(.+?)[ \t]*#*[ \t]*$/
const FENCE = /^ {0,3}(```+|~~~+)/

/**
 * Heading sections of a Markdown file (ATX headings only; `#` inside fenced
 * code is ignored). One segment per section, text = the verbatim source lines,
 * locator = line range, so chunks inside get exact line ranges. A heading with
 * no text of its own is folded into the next section.
 */
export function markdownSegments(text: string): Segment[] {
  const lines = text.replace(/\r\n?/g, "\n").split("\n")
  const marks: Array<{ level: number; title: string; line: number }> = []
  let fence: string | null = null
  lines.forEach((line, i) => {
    const f = FENCE.exec(line)
    if (f) {
      const marker = f[1]![0]!
      if (!fence) fence = marker
      else if (fence === marker) fence = null
      return
    }
    if (fence) return
    const m = ATX.exec(line)
    if (m) marks.push({ level: m[1]!.length, title: m[2]!.trim(), line: i })
  })

  // Sections: [preamble] + one per heading, each running to the line before the next.
  const sections: Section[] = []
  const first = marks[0]?.line ?? lines.length
  if (first > 0) sections.push({ level: 0, title: "", start: 0, end: first - 1 })
  marks.forEach((mk, i) => {
    sections.push({
      level: mk.level,
      title: mk.title,
      start: mk.line,
      end: (marks[i + 1]?.line ?? lines.length) - 1,
    })
  })

  const trail: Array<{ level: number; title: string }> = []
  const segments: Segment[] = []
  let foldFrom: number | null = null
  for (const s of sections) {
    if (s.level > 0) {
      while (trail.length && trail[trail.length - 1]!.level >= s.level) trail.pop()
      trail.push({ level: s.level, title: s.title })
    }
    let end = s.end
    while (end >= s.start && !lines[end]!.trim()) end--
    if (end < s.start) continue
    const body = lines.slice(s.start, end + 1)
    const headingOnly = s.level > 0 && body.length === 1
    if (headingOnly && s !== sections[sections.length - 1]) {
      foldFrom ??= s.start
      continue
    }
    const start = foldFrom ?? s.start
    foldFrom = null
    segments.push({
      text: lines.slice(start, end + 1).join("\n"),
      kind: "text",
      locator: makeLocator("line", start + 1, end + 1),
      headingPath: trail.map((t) => t.title),
      lineBase: start + 1,
    })
  }
  return segments
}

/** A file as one line-addressed segment (plain prose, code, or table rows). */
function wholeFile(text: string, kind: SegmentKind): Segment[] {
  const normalized = text.replace(/\r\n?/g, "\n").replace(/\s+$/, "")
  if (!normalized.trim()) return []
  let lineCount = 1
  for (let i = normalized.indexOf("\n"); i >= 0; i = normalized.indexOf("\n", i + 1)) lineCount++
  return [
    {
      text: normalized,
      kind,
      locator: makeLocator("line", 1, lineCount),
      lineBase: 1,
    },
  ]
}

/** Structured segments of a plain-text, Markdown, code or CSV file. */
export function textSegments(text: string, fileName: string): Segment[] {
  switch (textStrategy(fileName)) {
    case "markdown":
      return markdownSegments(text)
    case "plain":
      return wholeFile(text, "text")
    case "table":
      return wholeFile(text, "table")
    default:
      return wholeFile(text, "code")
  }
}
