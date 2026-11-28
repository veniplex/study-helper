import "server-only"
import { eq } from "drizzle-orm"
import { db } from "@/db"
import { material } from "@/db/schema"
import { classifyFile, type ExtractStrategy } from "@/lib/ai/filetypes"
import { extractSegments } from "@/lib/ai/extract"
import { isOverLimit } from "@/lib/ai/usage"
import { fileSize, readStoredText, saveText } from "@/lib/storage"
import { segmentsToText } from "./chunker"
import { deleteTextFiles, readSidecar, writeSidecar } from "./sidecar"
import type { Segment } from "./types"

/** Bounded preview of extracted text kept in the DB for quick search. */
export const PREVIEW_CHARS = 200_000

type MaterialRow = typeof material.$inferSelect

export type ExtractionOutcome =
  | { ok: true; segments: Segment[]; extractor: string }
  | { ok: false; reason: "no-text"; skipReason?: string }
  | { ok: false; reason: "missing-original" }

/** Types whose extraction is local and free; everything else costs a model call. */
function isFreeStrategy(strategy: ExtractStrategy): boolean {
  return (
    strategy === "pdf" ||
    strategy === "docx" ||
    strategy === "pptx" ||
    strategy === "xlsx" ||
    strategy === "text"
  )
}

async function exists(storagePath: string): Promise<boolean> {
  return fileSize(storagePath).then(
    () => true,
    () => false
  )
}

/** Stores plain text + sidecar for a material and points the row at them. */
async function persist(row: MaterialRow, extractor: string, segments: Segment[]): Promise<void> {
  const text = segmentsToText(segments)
  const textStoragePath = await saveText(row.userId, `${row.id}.txt`, text)
  await writeSidecar(textStoragePath, { version: 1, extractor, segments })
  const previous = row.textStoragePath
  await db
    .update(material)
    .set({ textStoragePath, charCount: text.length, textContent: text.slice(0, PREVIEW_CHARS) })
    .where(eq(material.id, row.id))
  if (previous && previous !== textStoragePath) await deleteTextFiles(previous)
}

function mediaExtractor(strategy: ExtractStrategy): string {
  return strategy === "audio" ? "transcript" : strategy === "image" ? "image" : "text"
}

/** Segments for cached text that has no sidecar and cannot be re-extracted. */
function plainSegments(text: string, strategy: ExtractStrategy): Segment[] {
  const kind = strategy === "audio" ? "transcript" : strategy === "image" ? "image" : "text"
  return text.trim() ? [{ text: text.trim(), kind, locator: null }] : []
}

/**
 * Media without extractable text: OCR images, transcribe audio/video. When the
 * capability is missing the reason is returned so the material does not just
 * show up as "skipped" without an explanation.
 */
async function extractMedia(
  row: MaterialRow,
  strategy: ExtractStrategy
): Promise<{ segments: Segment[]; extractor: string } | { skipReason: string }> {
  const storagePath = row.storagePath!
  if (strategy === "image") {
    const { resolveModelForUser } = await import("@/lib/ai/registry")
    if (!(await resolveModelForUser(row.userId))) {
      return { skipReason: "No AI model configured — image text (OCR) was not extracted." }
    }
    // OCR is a paid model call; gate it on the monthly cap (retryable).
    if (await isOverLimit(row.userId)) {
      return { skipReason: "Monthly AI usage limit reached — image OCR was skipped." }
    }
    const { extractImageText } = await import("@/lib/ai/media")
    const text = await extractImageText(storagePath, row.mimeType, row.userId)
    if (!text) {
      return { skipReason: "OCR returned no text (the configured model may not support images)." }
    }
    return { segments: plainSegments(text, "image"), extractor: "image" }
  }
  if (strategy === "audio") {
    const { getTranscriptionModel } = await import("@/lib/ai/registry")
    if (!(await getTranscriptionModel(row.userId))) {
      return {
        skipReason:
          "No transcription model available — audio/video needs an OpenAI or Groq provider.",
      }
    }
    // Transcription is a paid model call; gate it on the monthly cap.
    if (await isOverLimit(row.userId)) {
      return { skipReason: "Monthly AI usage limit reached — transcription was skipped." }
    }
    const { transcribeMediaSegments } = await import("@/lib/ai/media")
    const segments = await transcribeMediaSegments(storagePath, row.userId)
    if (!segments) return { skipReason: "Transcription returned no text." }
    return { segments, extractor: "transcript" }
  }
  return { skipReason: "No extractable text in this file type." }
}

async function setExtracting(materialId: string): Promise<void> {
  await db.update(material).set({ extractionStatus: "extracting" }).where(eq(material.id, materialId))
}

/**
 * Returns the material's structured extraction, writing the plain-text file and
 * the segment sidecar on the way.
 *
 * - Normal mode reuses what is stored: the sidecar when present; for a 1.x
 *   material that has text but no sidecar it re-extracts local file types
 *   (free) and falls back to the cached text for images and recordings, so a
 *   retry never pays for OCR or transcription twice.
 * - `refresh` mode (re-ingestion) always re-extracts local file types from the
 *   original file and reports `missing-original` when that file is gone. Paid
 *   extraction (OCR, transcription) is never run in this mode.
 */
export async function ensureExtraction(
  row: MaterialRow,
  opts: { refresh?: boolean } = {}
): Promise<ExtractionOutcome> {
  const storagePath = row.storagePath!
  const strategy = classifyFile(storagePath, row.mimeType)
  const refresh = opts.refresh === true

  if (refresh && !(await exists(storagePath))) return { ok: false, reason: "missing-original" }

  if (!refresh && row.textStoragePath && row.charCount != null) {
    const sidecar = await readSidecar(row.textStoragePath)
    if (sidecar) return { ok: true, segments: sidecar.segments, extractor: sidecar.extractor }
  }

  if (isFreeStrategy(strategy) && (refresh || (await exists(storagePath)))) {
    if (!refresh) await setExtracting(row.id)
    const extracted = await extractSegments(storagePath, row.mimeType)
    if (!extracted) {
      return { ok: false, reason: "no-text", skipReason: "No extractable text in this file." }
    }
    await persist(row, extracted.extractor, extracted.segments)
    return { ok: true, segments: extracted.segments, extractor: extracted.extractor }
  }

  // Images, recordings (or a local type whose original is gone): reuse cached text.
  if (row.textStoragePath && row.charCount != null) {
    try {
      const segments = plainSegments(await readStoredText(row.textStoragePath), strategy)
      if (segments.length) {
        const extractor = mediaExtractor(strategy)
        await writeSidecar(row.textStoragePath, { version: 1, extractor, segments })
        return { ok: true, segments, extractor }
      }
    } catch {
      // cached text missing — fall through
    }
  }
  if (refresh) return { ok: false, reason: "no-text", skipReason: "No stored text to re-index." }

  if (isFreeStrategy(strategy)) throw new Error("The original file is missing from storage")

  await setExtracting(row.id)
  const media = await extractMedia(row, strategy)
  if ("skipReason" in media) return { ok: false, reason: "no-text", skipReason: media.skipReason }
  await persist(row, media.extractor, media.segments)
  return { ok: true, segments: media.segments, extractor: media.extractor }
}
