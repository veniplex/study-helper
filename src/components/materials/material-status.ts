/**
 * How a material is described on screen: its kind in plain words and where it is in the
 * processing pipeline (uploaded, reading, indexing, summarising, ready; or failed). Pure,
 * so the mapping is tested without the browser.
 */

export type MaterialKind =
  | "link"
  | "pdf"
  | "slides"
  | "audio"
  | "video"
  | "image"
  | "archive"
  | "code"
  | "sheet"
  | "document"

const CODE_EXT =
  /\.(py|ipynb|js|jsx|ts|tsx|mjs|cjs|java|kt|c|h|cpp|cc|hpp|cs|go|rs|rb|php|swift|scala|sql|sh|bash|zsh|lua|dart|vue|svelte|r|pl|toml|ini|yaml|yml|json|xml|css|scss|html?)$/i

export function materialKind(item: {
  kind: "file" | "link"
  mimeType: string | null
  name: string
}): MaterialKind {
  const { kind, mimeType: mime, name } = item
  if (kind === "link") return "link"
  if (CODE_EXT.test(name)) return "code"
  if (/\.zip$/i.test(name) || mime === "application/zip") return "archive"
  if (/\.pptx?$/i.test(name) || mime?.includes("presentation")) return "slides"
  if (/\.pdf$/i.test(name) || mime === "application/pdf") return "pdf"
  if (mime?.startsWith("video/")) return "video"
  if (mime?.startsWith("audio/")) return "audio"
  if (mime?.startsWith("image/")) return "image"
  if (mime?.includes("spreadsheet") || /\.(xlsx?|csv)$/i.test(name)) return "sheet"
  return "document"
}

export type StatusKey =
  "pending" | "extracting" | "embedding" | "summarizing" | "ready" | "failed" | "skipped"

export type StatusView = {
  key: StatusKey
  /** Badge colour; the word always says the same thing. */
  tone: "soft" | "mint" | "lemon" | "rose"
  running: boolean
  /** 1 uploaded, 2 reading, 3 indexing, 4 summarising, 5 ready. */
  step: number
  /** Indexing progress 0 to 100 when the chunk counts are known, else null. */
  percent: number | null
}

const KEYS: readonly StatusKey[] = [
  "pending",
  "extracting",
  "embedding",
  "summarizing",
  "ready",
  "failed",
  "skipped",
]
const STEP: Record<StatusKey, number> = {
  pending: 1,
  extracting: 2,
  embedding: 3,
  summarizing: 4,
  ready: 5,
  failed: 0,
  skipped: 0,
}

export function materialStatus(item: {
  kind: "file" | "link"
  extractionStatus?: string | null
  chunksTotal?: number | null
  chunksEmbedded?: number | null
}): StatusView | null {
  if (item.kind !== "file") return null
  const key: StatusKey = (KEYS as readonly string[]).includes(item.extractionStatus ?? "")
    ? (item.extractionStatus as StatusKey)
    : "ready"
  const running =
    key === "pending" || key === "extracting" || key === "embedding" || key === "summarizing"
  const percent =
    key === "embedding" && item.chunksTotal != null && item.chunksTotal > 0
      ? Math.min(100, Math.round(((item.chunksEmbedded ?? 0) / item.chunksTotal) * 100))
      : null
  const tone =
    key === "ready" ? "mint" : key === "failed" ? "rose" : key === "skipped" ? "lemon" : "soft"
  return { key, tone, running, step: STEP[key], percent }
}

export function isProcessing(item: Parameters<typeof materialStatus>[0]): boolean {
  return materialStatus(item)?.running ?? false
}

/** True when a file can serve as a source (its text was read). */
export function isReadable(item: Parameters<typeof materialStatus>[0]): boolean {
  return materialStatus(item)?.key === "ready"
}
