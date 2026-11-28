import "server-only"
import { deleteFile, readStoredText, writeFileAt } from "@/lib/storage"
import { sidecarPathFor } from "./sidecar-path"
import { SEGMENT_KINDS, type Segment, type StructuredExtraction } from "./types"

/** Persists the structured extraction next to the material's plain-text file. */
export async function writeSidecar(
  textStoragePath: string,
  extraction: StructuredExtraction
): Promise<void> {
  await writeFileAt(
    sidecarPathFor(textStoragePath),
    Buffer.from(JSON.stringify(extraction), "utf8")
  )
}

function isSegment(value: unknown): value is Segment {
  if (!value || typeof value !== "object") return false
  const s = value as Record<string, unknown>
  return (
    typeof s.text === "string" &&
    SEGMENT_KINDS.includes(s.kind as never) &&
    (s.locator === null || (typeof s.locator === "object" && s.locator !== null))
  )
}

/** Reads the sidecar; null when it is missing, unreadable or of an unknown shape. */
export async function readSidecar(textStoragePath: string): Promise<StructuredExtraction | null> {
  try {
    const parsed: unknown = JSON.parse(await readStoredText(sidecarPathFor(textStoragePath)))
    if (!parsed || typeof parsed !== "object") return null
    const p = parsed as Partial<StructuredExtraction>
    if (p.version !== 1 || !Array.isArray(p.segments) || !p.segments.every(isSegment)) return null
    return { version: 1, extractor: String(p.extractor ?? "unknown"), segments: p.segments }
  } catch {
    return null
  }
}

/** Deletes a text file together with its sidecar. Best-effort. */
export async function deleteTextFiles(textStoragePath: string): Promise<void> {
  await deleteFile(textStoragePath).catch(() => {})
  await deleteFile(sidecarPathFor(textStoragePath)).catch(() => {})
}
