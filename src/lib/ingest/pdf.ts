/**
 * PDF extraction with page locators and heuristic headings.
 *
 * `readPdfPages` pulls positioned text lines out of pdf.js; `pdfSegments` is the
 * pure part (furniture removal, heading detection, paragraph building) so it can
 * be tested without a PDF.
 *
 * Heading detection is deliberately conservative and based on FONT SIZE only
 * (pdf.js does not expose weight or the real font name cheaply): a line is a
 * heading when it is clearly larger than the document's body text. Documents
 * where headings are the same size as the body (bold only), where large type
 * is used for decoration, or that have no text layer get no headings.
 */
import { makeLocator } from "@/lib/model"
import type { Segment } from "./types"

export type PdfLine = {
  text: string
  /** Baseline y in PDF points (origin bottom-left). */
  y: number
  /** Font size in points (largest run on the line). */
  size: number
}

export type PdfPage = {
  number: number
  height: number
  /** Lines in reading order as pdf.js delivers them. */
  lines: PdfLine[]
}

/** A heading must be at least this much larger than the body text. */
const HEADING_RATIO = 1.15
/** More than this share of lines being "large" means large type is not a heading signal. */
const MAX_HEADING_SHARE = 0.3
const MAX_HEADING_CHARS = 160
const MAX_HEADING_LEVELS = 3
/** Running headers and footers sit in this fraction at the top or bottom of the page. */
const EDGE_FRACTION = 0.1
/** A repeated edge line is furniture when it appears on this share of pages. */
const FURNITURE_PAGE_SHARE = 0.6
const FURNITURE_MIN_PAGES = 4
/** New paragraph when the gap to the previous baseline exceeds this many times the font size. */
const PARAGRAPH_GAP = 1.65

const TERMINAL = /[.!?:;…)"”»\]]$/

type PdfItem = { str: string; height?: number; hasEOL?: boolean; transform: number[] }

/** Reads positioned text lines per page. Throws on unreadable PDFs. */
export async function readPdfPages(data: Uint8Array): Promise<PdfPage[]> {
  const { getDocumentProxy } = await import("unpdf")
  const pdf = await getDocumentProxy(data)
  try {
    const pages: PdfPage[] = []
    for (let n = 1; n <= pdf.numPages; n++) {
      const page = await pdf.getPage(n)
      const view = page.view as number[]
      const content = await page.getTextContent()
      const lines: PdfLine[] = []
      let cur: { text: string; y: number; size: number } | null = null
      const push = () => {
        if (cur && cur.text.trim()) {
          lines.push({ text: cur.text.replace(/\s+/g, " ").trim(), y: cur.y, size: cur.size })
        }
        cur = null
      }
      for (const raw of content.items as unknown[]) {
        const item = raw as Partial<PdfItem>
        if (typeof item.str !== "string" || !item.transform) continue
        const size = item.height || Math.abs(item.transform[3] ?? 0)
        const y = item.transform[5] ?? 0
        const open = cur as { text: string; y: number; size: number } | null
        if (open && Math.abs(y - open.y) > Math.max(2, 0.4 * Math.max(open.size, size))) push()
        if (!cur) cur = { text: "", y, size: 0 }
        const line = cur as { text: string; y: number; size: number }
        line.text += item.str
        if (item.str.trim()) line.size = Math.max(line.size, size)
        if (item.hasEOL) push()
      }
      push()
      pages.push({ number: n, height: (view[3] ?? 792) - (view[1] ?? 0), lines })
      page.cleanup()
    }
    return pages
  } finally {
    await pdf.destroy().catch(() => {})
  }
}

const round05 = (n: number) => Math.round(n * 2) / 2

function furnitureKey(text: string): string {
  return text.replace(/\d+/g, "#").trim().toLowerCase()
}

/** Drops running headers/footers/page numbers that repeat on most pages. */
function removeFurniture(pages: PdfPage[]): PdfPage[] {
  if (pages.length < FURNITURE_MIN_PAGES) return pages
  const counts = new Map<string, number>()
  const atEdge = (p: PdfPage, l: PdfLine, minY = 0) =>
    l.y > minY + p.height * (1 - EDGE_FRACTION) || l.y < minY + p.height * EDGE_FRACTION
  for (const p of pages) {
    const seen = new Set<string>()
    for (const l of p.lines) if (atEdge(p, l)) seen.add(furnitureKey(l.text))
    for (const k of seen) counts.set(k, (counts.get(k) ?? 0) + 1)
  }
  const furniture = new Set(
    [...counts]
      .filter(([, n]) => n >= Math.max(3, FURNITURE_PAGE_SHARE * pages.length))
      .map(([k]) => k)
  )
  if (furniture.size === 0) return pages
  return pages.map((p) => ({
    ...p,
    lines: p.lines.filter((l) => !(atEdge(p, l) && furniture.has(furnitureKey(l.text)))),
  }))
}

/** Most common font size, weighted by characters: the body text size. */
function bodySize(pages: PdfPage[]): number | null {
  const weight = new Map<number, number>()
  for (const p of pages) {
    for (const l of p.lines) {
      const s = round05(l.size)
      weight.set(s, (weight.get(s) ?? 0) + l.text.length)
    }
  }
  let best: number | null = null
  let bestWeight = 0
  for (const [size, w] of weight) {
    if (w > bestWeight && size > 0) {
      best = size
      bestWeight = w
    }
  }
  return best
}

type Heading = { level: number; text: string }

/** Heading level (1 = largest) per line, or 0. Empty map when headings are not detectable. */
function detectHeadings(pages: PdfPage[]): Map<PdfLine, number> {
  const levels = new Map<PdfLine, number>()
  const body = bodySize(pages)
  if (!body) return levels
  const all = pages.flatMap((p) => p.lines)
  const candidates = all.filter(
    (l) =>
      round05(l.size) >= body * HEADING_RATIO &&
      round05(l.size) - body >= 1 &&
      l.text.length <= MAX_HEADING_CHARS &&
      /\p{L}/u.test(l.text)
  )
  if (candidates.length === 0 || candidates.length > all.length * MAX_HEADING_SHARE) return levels
  const sizes = [...new Set(candidates.map((l) => round05(l.size)))].sort((a, b) => b - a)
  for (const l of candidates) {
    const rank = sizes.indexOf(round05(l.size)) + 1
    levels.set(l, Math.min(rank, MAX_HEADING_LEVELS))
  }
  return levels
}

type Section = {
  page: number
  path: string[]
  paragraphs: string[]
  /** Section began at the top of the page with no heading of its own. */
  startsAtTop: boolean
}

/** Segments from page lines. Pure. */
export function pdfSegments(rawPages: PdfPage[]): Segment[] {
  const pages = removeFurniture(rawPages)
  const headings = detectHeadings(pages)
  const trail: Heading[] = []
  const sections: Section[] = []

  for (const page of pages) {
    let section: Section | null = {
      page: page.number,
      path: trail.map((h) => h.text),
      paragraphs: [],
      startsAtTop: true,
    }
    let paragraph: string[] = []
    let prev: PdfLine | null = null
    let prevWasHeading: PdfLine | null = null

    const flushParagraph = () => {
      if (paragraph.length && section) section.paragraphs.push(paragraph.join(" "))
      paragraph = []
    }
    const flushSection = () => {
      flushParagraph()
      if (section && section.paragraphs.length) sections.push(section)
      section = null
    }

    for (const line of page.lines) {
      const level = headings.get(line)
      if (level) {
        // Consecutive same-level heading lines are one wrapped title.
        if (prevWasHeading && headings.get(prevWasHeading) === level && section) {
          const last = section.paragraphs.length - 1
          if (last >= 0 && paragraph.length === 0) {
            section.paragraphs[last] = `${section.paragraphs[last]} ${line.text}`
            const top = trail[trail.length - 1]
            if (top) {
              top.text = `${top.text} ${line.text}`
              section.path = trail.map((h) => h.text)
            }
            prev = line
            prevWasHeading = line
            continue
          }
        }
        flushSection()
        while (trail.length && trail[trail.length - 1]!.level >= level) trail.pop()
        trail.push({ level, text: line.text })
        section = {
          page: page.number,
          path: trail.map((h) => h.text),
          paragraphs: [line.text],
          startsAtTop: false,
        }
        prev = line
        prevWasHeading = line
        continue
      }
      if (!section) {
        section = {
          page: page.number,
          path: trail.map((h) => h.text),
          paragraphs: [],
          startsAtTop: false,
        }
      }
      const gap = prev ? prev.y - line.y : 0
      if (paragraph.length && (prevWasHeading || gap > PARAGRAPH_GAP * Math.max(line.size, 1))) {
        flushParagraph()
      }
      paragraph.push(line.text)
      prev = line
      prevWasHeading = null
    }
    flushSection()
  }

  const segments: Segment[] = []
  let lastPage = 0
  let lastParagraph = ""
  for (const s of sections) {
    const text = s.paragraphs.join("\n\n")
    const segment: Segment = {
      text,
      kind: "text",
      locator: makeLocator("page", s.page),
      headingPath: s.path,
    }
    if (
      s.startsAtTop &&
      s.page === lastPage + 1 &&
      lastParagraph &&
      !TERMINAL.test(lastParagraph) &&
      /^\p{Ll}/u.test(s.paragraphs[0] ?? "")
    ) {
      segment.continuesPrevious = true
    }
    segments.push(segment)
    lastPage = s.page
    lastParagraph = s.paragraphs[s.paragraphs.length - 1] ?? ""
  }
  return segments
}

/** Structured segments of a PDF. Empty for PDFs without a text layer (scans). */
export async function extractPdfSegments(data: Uint8Array): Promise<Segment[]> {
  return pdfSegments(await readPdfPages(data))
}
