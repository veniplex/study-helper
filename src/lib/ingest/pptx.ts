import { makeLocator } from "@/lib/model"
import type { Segment } from "./types"
import { attr, blocks, decodeXml, openTags, parseRels, resolveTarget, utf8 } from "./xml"
import { OFFICE_ZIP_LIMITS, safeUnzip, type ZipLimits } from "./zip"

const WANTED =
  /^ppt\/(?:presentation\.xml|_rels\/presentation\.xml\.rels|slides\/slide\d+\.xml|slides\/_rels\/slide\d+\.xml\.rels|notesSlides\/notesSlide\d+\.xml)$/

type Shape = { placeholder: string | null; paragraphs: string[] }

/** Text of one `<a:p>`: runs concatenated, line breaks as spaces. */
function paragraphText(inner: string): string {
  const withBreaks = inner.replace(/<a:br\b[^>]*\/?>/g, "<a:t> </a:t>")
  const runs = blocks(withBreaks, "t").map(([, t]) => decodeXml(t.replace(/<[^>]+>/g, "")))
  return runs.join("").replace(/\s+/g, " ").trim()
}

function shapesOf(xml: string): Shape[] {
  const out: Shape[] = []
  const re = /<p:(sp|graphicFrame)\b[\s\S]*?<\/p:\1>/g
  let m: RegExpExecArray | null
  while ((m = re.exec(xml)) !== null) {
    const body = m[0]
    const ph = openTags(body, "ph")[0]
    const placeholder = ph ? (attr(ph, "type") ?? "body") : null
    const paragraphs = blocks(body, "p")
      .map(([, inner]) => paragraphText(inner))
      .filter(Boolean)
    if (paragraphs.length) out.push({ placeholder, paragraphs })
  }
  if (out.length) return out
  // Minimal XML without shape wrappers: fall back to every paragraph / run.
  const paragraphs = blocks(xml, "p")
    .map(([, inner]) => paragraphText(inner))
    .filter(Boolean)
  if (paragraphs.length) return [{ placeholder: null, paragraphs }]
  const runs = blocks(xml, "t")
    .map(([, t]) => decodeXml(t.replace(/<[^>]+>/g, "")).trim())
    .filter(Boolean)
  return runs.length ? [{ placeholder: null, paragraphs: [runs.join(" ")] }] : []
}

const TITLE_TYPES = new Set(["title", "ctrTitle"])
const NOTES_SKIP = new Set(["sldNum", "sldImg", "hdr", "ftr", "dt"])

/** Slide file names in presentation order (presentation.xml), numeric order as fallback. */
function slideOrder(files: Record<string, Uint8Array>): string[] {
  const all = Object.keys(files).filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n))
  const numeric = [...all].sort(
    (a, b) =>
      Number(/slide(\d+)\.xml/.exec(a)?.[1] ?? 0) - Number(/slide(\d+)\.xml/.exec(b)?.[1] ?? 0)
  )
  const pres = utf8(files["ppt/presentation.xml"])
  if (!pres) return numeric
  const rels = parseRels(utf8(files["ppt/_rels/presentation.xml.rels"]))
  const ordered: string[] = []
  for (const tag of openTags(pres, "sldId")) {
    const rel = rels.get(attr(tag, "r:id") ?? "")
    if (!rel) continue
    const path = resolveTarget("ppt", rel.target)
    if (files[path]) ordered.push(path)
  }
  return ordered.length ? ordered : numeric
}

/**
 * One segment per slide (title as heading, locator = position in the deck) plus
 * one `notes` segment per slide that has speaker notes. Slide order follows
 * `presentation.xml`, not the file numbering.
 */
export function extractPptxSegments(
  buffer: Uint8Array,
  limits: ZipLimits = OFFICE_ZIP_LIMITS
): Segment[] {
  const files = safeUnzip(buffer, { limits, include: (n) => WANTED.test(n) })
  const segments: Segment[] = []
  slideOrder(files).forEach((path, i) => {
    const slideNo = i + 1
    const shapes = shapesOf(utf8(files[path]) ?? "")
    const titleShape = shapes.find((s) => s.placeholder && TITLE_TYPES.has(s.placeholder))
    const title = titleShape?.paragraphs.join(" ") ?? ""
    const body = shapes.filter((s) => s !== titleShape).flatMap((s) => s.paragraphs)
    const headingPath = title ? [title] : []
    const locator = makeLocator("slide", slideNo)
    const text = [title, ...body].filter(Boolean).join("\n\n")
    if (text) segments.push({ text, kind: "text", locator, headingPath })

    // Speaker notes: slide rels → notesSlide part.
    const relsPath = path.replace(/slides\/(slide\d+\.xml)$/, "slides/_rels/$1.rels")
    const rels = parseRels(utf8(files[relsPath]))
    for (const rel of rels.values()) {
      if (!rel.type.endsWith("/notesSlide")) continue
      const notesPath = resolveTarget("ppt/slides", rel.target)
      const xml = utf8(files[notesPath])
      if (!xml) continue
      const shapesN = shapesOf(xml).filter((s) => !s.placeholder || !NOTES_SKIP.has(s.placeholder))
      const bodyN = shapesN.filter((s) => s.placeholder === "body")
      const notes = (bodyN.length ? bodyN : shapesN).flatMap((s) => s.paragraphs).join("\n\n")
      if (notes) segments.push({ text: notes, kind: "notes", locator, headingPath })
    }
  })
  return segments
}
