import "server-only"
import { fileSize, readFileBuffer } from "@/lib/storage"
import { classifyFile } from "./filetypes"
import { extractDocxSegments } from "@/lib/ingest/docx"
import { extractPdfSegments } from "@/lib/ingest/pdf"
import { extractPptxSegments } from "@/lib/ingest/pptx"
import { extractXlsxSegments } from "@/lib/ingest/xlsx"
import { textSegments } from "@/lib/ingest/text"
import { segmentsToText } from "@/lib/ingest/chunker"
import type { Segment } from "@/lib/ingest/types"

/**
 * Cap on plain-text/code files read verbatim. Raised well above the old 2 MB so
 * large lecture transcripts / CSV exports are covered; still bounded so a single
 * pathological file can't exhaust memory (binary formats go through their own
 * parsers). Configurable via MAX_TEXT_EXTRACT_MB.
 */
const MAX_TEXT_BYTES = (Number(process.env.MAX_TEXT_EXTRACT_MB) || 25) * 1024 * 1024

/**
 * Cap for binary document formats (PDF/DOCX/PPTX/XLSX), which must be loaded
 * fully into memory for their parsers. Configurable via MAX_DOC_EXTRACT_MB.
 */
const MAX_DOC_BYTES = (Number(process.env.MAX_DOC_EXTRACT_MB) || 300) * 1024 * 1024

export class ExtractionTooLargeError extends Error {
  constructor(sizeBytes: number, maxBytes: number) {
    super(
      `File too large to extract (${Math.round(sizeBytes / 1024 / 1024)} MB, ` +
        `max ${Math.round(maxBytes / 1024 / 1024)} MB)`
    )
    this.name = "ExtractionTooLargeError"
  }
}

async function assertExtractableSize(storagePath: string, maxBytes: number): Promise<void> {
  const size = await fileSize(storagePath)
  if (size > maxBytes) throw new ExtractionTooLargeError(size, maxBytes)
}

/** Truncates to at most `maxBytes` without splitting a multi-byte UTF-8 char. */
export function truncateUtf8(buffer: Buffer, maxBytes: number): string {
  if (buffer.length <= maxBytes) return buffer.toString("utf8")
  let end = maxBytes
  // Back up past any continuation bytes (10xxxxxx) so the cut lands on a
  // character boundary instead of producing a replacement char.
  // end starts at maxBytes < buffer.length and only shrinks, so buffer[end] exists.
  while (end > 0 && (buffer[end]! & 0b1100_0000) === 0b1000_0000) end--
  return buffer.subarray(0, end).toString("utf8")
}

export type ExtractedSegments = { extractor: string; segments: Segment[] }

/**
 * Extracts positioned text segments from a stored material file (PDF pages,
 * slides with notes, DOCX sections, sheets, Markdown sections, code/text with
 * line ranges). Routing is by extension + MIME (`classifyFile`). Returns null
 * for types with no extractable text (images, audio, video and unknown
 * binaries) — those are handled by the media pipeline — and for files whose
 * text layer is empty (scanned PDFs). Throws ExtractionTooLargeError for files
 * beyond the memory-safety caps.
 */
export async function extractSegments(
  storagePath: string,
  mimeType: string | null
): Promise<ExtractedSegments | null> {
  const strategy = classifyFile(storagePath, mimeType)
  const done = (extractor: string, segments: Segment[]) =>
    segments.length ? { extractor, segments } : null

  switch (strategy) {
    case "pdf": {
      await assertExtractableSize(storagePath, MAX_DOC_BYTES)
      return done("pdf", await extractPdfSegments(new Uint8Array(await readFileBuffer(storagePath))))
    }
    case "docx": {
      await assertExtractableSize(storagePath, MAX_DOC_BYTES)
      return done("docx", await extractDocxSegments(await readFileBuffer(storagePath)))
    }
    case "pptx": {
      await assertExtractableSize(storagePath, MAX_DOC_BYTES)
      return done("pptx", extractPptxSegments(new Uint8Array(await readFileBuffer(storagePath))))
    }
    case "xlsx": {
      await assertExtractableSize(storagePath, MAX_DOC_BYTES)
      return done("xlsx", extractXlsxSegments(new Uint8Array(await readFileBuffer(storagePath))))
    }
    case "text": {
      const buffer = await readFileBuffer(storagePath)
      return done("text", textSegments(truncateUtf8(buffer, MAX_TEXT_BYTES), storagePath))
    }
    default:
      return null
  }
}

/**
 * Plain-text view of `extractSegments`, for callers that only need the text.
 * Null under the same conditions.
 */
export async function extractText(
  storagePath: string,
  mimeType: string | null
): Promise<string | null> {
  const extracted = await extractSegments(storagePath, mimeType)
  return extracted ? segmentsToText(extracted.segments) || null : null
}
