/**
 * Plain-text extractors for OOXML office files (PPTX/XLSX), kept for callers that
 * only need text. They are views over the structured extractors in
 * `@/lib/ingest` (which read only the needed XML parts and bound entry count and
 * size before inflating anything) — no server-only deps, so they stay
 * unit-testable. DOCX is handled via `mammoth` in `@/lib/ingest/docx`.
 */
import { segmentsToText } from "@/lib/ingest/chunker"
import { extractPptxSegments } from "@/lib/ingest/pptx"
import { extractXlsxSegments } from "@/lib/ingest/xlsx"

/** Extracts slide text (and speaker notes) from a .pptx buffer, in slide order. */
export function extractPptxText(buffer: Uint8Array): string {
  return segmentsToText(extractPptxSegments(buffer))
}

/** Extracts text from a .xlsx buffer, one block per sheet. */
export function extractXlsxText(buffer: Uint8Array): string {
  return segmentsToText(extractXlsxSegments(buffer))
}
