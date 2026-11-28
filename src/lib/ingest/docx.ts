import type { ChunkLocator } from "@/lib/model"
import type { Segment } from "./types"
import { decodeXml } from "./xml"
import { inspectZip, OFFICE_ZIP_LIMITS, type ZipLimits } from "./zip"

type Block = { kind: "heading"; level: number; text: string } | { kind: "para"; text: string }

function inlineText(html: string): string {
  return decodeXml(
    html
      .replace(/<br\s*\/?>/gi, " ")
      .replace(/<img\b[^>]*>/gi, "")
      .replace(/<[^>]+>/g, "")
  )
    .replace(/\s+/g, " ")
    .trim()
}

/** Block-level pieces of mammoth's HTML, in document order. Tables become row lines. */
export function htmlBlocks(html: string): Block[] {
  const out: Block[] = []
  const re = /<(h[1-6]|p|li|table)(?:\s[^>]*)?>([\s\S]*?)<\/\1>/gi
  let m: RegExpExecArray | null
  while ((m = re.exec(html)) !== null) {
    const tag = m[1]!.toLowerCase()
    const inner = m[2] ?? ""
    if (tag === "table") {
      const rows = [...inner.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)]
        .map((r) =>
          [...(r[1] ?? "").matchAll(/<t[dh]\b[^>]*>([\s\S]*?)<\/t[dh]>/gi)]
            .map((c) => inlineText(c[1] ?? ""))
            .join(" | ")
            .trim()
        )
        .filter((r) => r.replace(/[|\s]/g, ""))
      if (rows.length) out.push({ kind: "para", text: rows.join("\n") })
      continue
    }
    const text = inlineText(inner)
    if (!text) continue
    if (tag.startsWith("h")) out.push({ kind: "heading", level: Number(tag[1]), text })
    else out.push({ kind: "para", text: tag === "li" ? `- ${text}` : text })
  }
  return out
}

const paragraphLocator = (start: number, end: number): ChunkLocator =>
  end === start
    ? { kind: "line", start, label: `¶ ${start}` }
    : { kind: "line", start, end, label: `¶ ${start}–${end}` }

/**
 * Sections from heading styles: every heading opens a segment whose heading path
 * is the trail of enclosing headings; text before the first heading is its own
 * segment. DOCX has no stable page numbers, so the locator is the range of body
 * blocks (headings, paragraphs, list items, tables) the section covers, as
 * kind `line` with label "¶ 12–18". Pure; the mammoth call is in `extractDocxSegments`.
 */
export function docxSegmentsFromBlocks(blocks: Block[]): Segment[] {
  const segments: Segment[] = []
  const trail: Array<{ level: number; text: string }> = []
  let current: { text: string[]; path: string[]; first: number; last: number } | null = null

  const flush = () => {
    if (current && current.text.length) {
      segments.push({
        text: current.text.join("\n\n"),
        kind: "text",
        locator: paragraphLocator(current.first, current.last),
        headingPath: current.path,
      })
    }
    current = null
  }

  blocks.forEach((block, i) => {
    const n = i + 1
    if (block.kind === "heading") {
      flush()
      while (trail.length && trail[trail.length - 1]!.level >= block.level) trail.pop()
      trail.push({ level: block.level, text: block.text })
      current = { text: [block.text], path: trail.map((t) => t.text), first: n, last: n }
    } else {
      current ??= { text: [], path: trail.map((t) => t.text), first: n, last: n }
      current.text.push(block.text)
      current.last = n
    }
  })
  flush()

  // A heading directly followed by a deeper heading carries no text of its own:
  // fold its line into the next section so the text stays complete.
  const folded: Segment[] = []
  let carry: Segment | null = null
  for (const seg of segments) {
    const headingOnly = seg.text === seg.headingPath?.[seg.headingPath.length - 1]
    if (carry) {
      seg.text = `${carry.text}\n\n${seg.text}`
      seg.locator = {
        ...paragraphLocator(carry.locator!.start, seg.locator!.end ?? seg.locator!.start),
      }
      carry = null
    }
    if (headingOnly && seg !== segments[segments.length - 1]) carry = seg
    else folded.push(seg)
  }
  return folded
}

/** Converts a DOCX to structured segments with mammoth (HTML, headings from styles). */
export async function extractDocxSegments(
  buffer: Buffer,
  limits: ZipLimits = OFFICE_ZIP_LIMITS
): Promise<Segment[]> {
  // mammoth reads the whole container itself: bound it by the declared sizes first.
  inspectZip(new Uint8Array(buffer), { limits })
  const mammoth = await import("mammoth")
  const { value } = await mammoth.convertToHtml(
    { buffer },
    {
      // Images are not extracted here (figures are a later package); an empty
      // src also keeps base64 blobs out of the HTML.
      convertImage: mammoth.images.imgElement(async () => ({ src: "" })),
    }
  )
  return docxSegmentsFromBlocks(htmlBlocks(value))
}
