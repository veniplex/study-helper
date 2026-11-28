import type { ChunkLocator } from "@/lib/model"

/**
 * What a segment's text is, which decides how the chunker splits it:
 * - `text`       prose; split at paragraphs, then sentences,
 * - `notes`      speaker notes of a slide (prose, never merged with the slide body),
 * - `table`      spreadsheet / CSV rows; split at line boundaries,
 * - `code`       source code and structured text; split at line boundaries,
 * - `transcript` one utterance block of a recording; adjacent ones may share a chunk,
 * - `image`      OCR / description of an image (one segment).
 */
export const SEGMENT_KINDS = ["text", "notes", "table", "code", "transcript", "image"] as const
export type SegmentKind = (typeof SEGMENT_KINDS)[number]

/**
 * One positioned block of extracted text: a page (or a part of it between two
 * headings), a slide, a speaker-notes block, a DOCX section, a sheet, a
 * Markdown section, a stretch of a transcript. A chunk never spans two
 * segments, with the two exceptions below.
 */
export type Segment = {
  text: string
  kind: SegmentKind
  /** Where the text sits in the file. `null` = position unknown (e.g. a
   *  transcript from a provider that returned no timestamps, or a material
   *  extracted before 2.0). */
  locator: ChunkLocator | null
  /** Heading trail from the document root down to this segment's heading. */
  headingPath?: string[]
  /**
   * The first paragraph of this segment is the continuation of the last
   * paragraph of the previous segment (a sentence broken by a page break). The
   * chunker may then let one chunk span both, with a range locator.
   */
  continuesPrevious?: boolean
  /**
   * Source line number (1-based) of the first line of `text`. When set, `text`
   * is a verbatim slice of the source lines, so the chunker can give every
   * chunk its own exact line range instead of the whole segment's.
   */
  lineBase?: number
}

/** A leaf chunk ready to be embedded and stored (`material_chunk`, level 0). */
export type Chunk = {
  /** 0-based, dense, deterministic for the same segments. */
  chunkIndex: number
  content: string
  /** `null` when the source position is unknown. A range when the chunk
   *  covers more than one position (a paragraph over a page break, a stretch
   *  of a transcript, several lines). */
  locator: ChunkLocator | null
  headingPath: string[]
  /** Index of the first and last segment this chunk's text comes from. */
  segmentRange: [number, number]
}

/** The persisted result of extraction, next to the plain `.txt`. */
export type StructuredExtraction = {
  /** Bumped when the segment shape changes incompatibly. */
  version: 1
  /** Which extractor produced it ("pdf", "pptx", "docx", "xlsx", "markdown", ...). */
  extractor: string
  segments: Segment[]
}
