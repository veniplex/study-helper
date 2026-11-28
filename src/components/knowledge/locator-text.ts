import { formatClock, parseLocatorLabel, type ViewerLocator } from "@/components/materials/locator"

type Translate = (key: string, values?: Record<string, string | number>) => string

/** "slide 13" in the learner's language ("Folie 13"); `topics.locator.*` holds the words. */
export function localizeLocator(locator: ViewerLocator, t: Translate): string {
  const { kind, start, end } = locator
  if (kind === "timestamp") {
    return end != null ? `${formatClock(start)}–${formatClock(end)}` : formatClock(start)
  }
  const range = end != null && end !== start
  const key = kind === "page" ? "page" : kind === "slide" ? "slide" : "line"
  return range ? t(`locator.${key}s`, { start, end: end! }) : t(`locator.${key}`, { start })
}

/**
 * The text of a source pill's place. The stored label is English ("slide 13"), so it is read
 * back into a position and worded again; an unreadable label is shown as stored.
 */
export function placeText(label: string | null | undefined, t: Translate): string | null {
  if (!label) return null
  const parsed = parseLocatorLabel(label)
  return parsed ? localizeLocator(parsed, t) : label
}
