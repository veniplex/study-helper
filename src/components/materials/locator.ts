/**
 * Locators: where in a material a source points ("slide 13", "pp. 4-5", "12:30").
 * Pure helpers shared by the source pills (topic detail) and the viewer, which
 * accepts the position in the URL (`?page=`, `?slide=`, `?t=` seconds, `?line=`).
 */

export type ViewerLocatorKind = "page" | "slide" | "line" | "timestamp"

export type ViewerLocator = { kind: ViewerLocatorKind; start: number; end?: number }

/** The stored label of a source ("p. 4", "slides 3–5", "1:02:03") back into a position. */
export function parseLocatorLabel(label: string | null | undefined): ViewerLocator | null {
  if (!label) return null
  const text = label.trim()
  const prefixed = /^(pp?\.|slides?|lines?)\s*(\d+)(?:\s*[-\u2013\u2014]\s*(\d+))?$/i.exec(text)
  if (prefixed) {
    const word = prefixed[1]!.toLowerCase()
    const kind: ViewerLocatorKind = word.startsWith("p")
      ? "page"
      : word.startsWith("s")
        ? "slide"
        : "line"
    const start = Number(prefixed[2])
    const end = prefixed[3] ? Number(prefixed[3]) : undefined
    return end !== undefined && end !== start ? { kind, start, end } : { kind, start }
  }
  const time = /^(\d{1,3}(?::\d{2}){1,2})(?:\s*[-\u2013\u2014]\s*(\d{1,3}(?::\d{2}){1,2}))?$/.exec(
    text
  )
  if (time) {
    const start = clockToSeconds(time[1]!)
    const end = time[2] ? clockToSeconds(time[2]) : undefined
    return end !== undefined && end !== start
      ? { kind: "timestamp", start, end }
      : { kind: "timestamp", start }
  }
  return null
}

function clockToSeconds(clock: string): number {
  return clock.split(":").reduce((total, part) => total * 60 + Number(part), 0)
}

/** Query string of a locator for the viewer, without the leading "?". */
export function locatorQuery(locator: ViewerLocator): string {
  const start = Math.max(0, Math.floor(locator.start))
  switch (locator.kind) {
    case "page":
      return `page=${Math.max(1, start)}`
    case "slide":
      return `slide=${Math.max(1, start)}`
    case "line":
      return `line=${Math.max(1, start)}`
    case "timestamp":
      return `t=${start}`
  }
}

/** Link of a source pill: the material viewer at the cited place (the plain viewer without a locator). */
export function materialViewerHref(materialId: string, locator: ViewerLocator | null): string {
  const base = `/materials/${materialId}`
  return locator ? `${base}?${locatorQuery(locator)}` : base
}

type RawParam = string | string[] | undefined

function positive(value: RawParam, min: number): number | null {
  const raw = Array.isArray(value) ? value[0] : value
  if (raw == null || !/^\d{1,9}$/.test(raw)) return null
  const n = Number(raw)
  return n >= min ? n : null
}

/** Reads the viewer's search params; the first recognised one wins (page, slide, t, line). */
export function parseViewerLocator(params: {
  page?: RawParam
  slide?: RawParam
  t?: RawParam
  line?: RawParam
}): ViewerLocator | null {
  const page = positive(params.page, 1)
  if (page != null) return { kind: "page", start: page }
  const slide = positive(params.slide, 1)
  if (slide != null) return { kind: "slide", start: slide }
  const t = positive(params.t, 0)
  if (t != null) return { kind: "timestamp", start: t }
  const line = positive(params.line, 1)
  if (line != null) return { kind: "line", start: line }
  return null
}

/** The PDF page a locator opens at (slides are shown as pages when a deck is a PDF); null when it has none. */
export function pdfPageFor(locator: ViewerLocator | null): number | null {
  if (!locator) return null
  return locator.kind === "page" || locator.kind === "slide" ? locator.start : null
}

/** Seconds a media player seeks to; null when the locator is not a time. */
export function mediaSecondsFor(locator: ViewerLocator | null): number | null {
  return locator?.kind === "timestamp" ? locator.start : null
}

/** "1:02:03" or "12:30". */
export function formatClock(total: number): string {
  const s = Math.max(0, Math.floor(total))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const sec = s % 60
  const mm = h > 0 ? String(m).padStart(2, "0") : String(m)
  return `${h > 0 ? `${h}:` : ""}${mm}:${String(sec).padStart(2, "0")}`
}
