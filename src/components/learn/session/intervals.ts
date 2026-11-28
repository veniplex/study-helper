/**
 * Next-interval label for a rating button, in the learner's language ("10 min", "4 days").
 * Same buckets as `formatReviewInterval` in the scheduler, but spoken by Intl instead of a
 * fixed "d"/"mo" abbreviation.
 */
export function formatIntervalLabel(from: Date, due: Date, locale: string): string {
  const unit = (value: number, name: "minute" | "hour" | "day" | "month") =>
    new Intl.NumberFormat(locale, { style: "unit", unit: name, unitDisplay: "short" }).format(value)
  const minutes = Math.round((due.getTime() - from.getTime()) / 60000)
  if (minutes < 1) return `< ${unit(1, "minute")}`
  if (minutes < 60) return unit(minutes, "minute")
  const hours = Math.round(minutes / 60)
  if (hours < 24) return unit(hours, "hour")
  const days = Math.round(hours / 24)
  if (days < 30) return unit(days, "day")
  return unit(Math.round(days / 30), "month")
}

export type ReturnBuckets = { today: number; tomorrow: number; later: number }

/**
 * Where the cards of a finished session land: later today (an "Again" that is still short),
 * tomorrow, or further out. Days are the learner's local calendar days.
 */
export function bucketReturns(dues: readonly Date[], now: Date): ReturnBuckets {
  const startOfTomorrow = new Date(now)
  startOfTomorrow.setHours(24, 0, 0, 0)
  const startOfDayAfter = new Date(startOfTomorrow)
  startOfDayAfter.setDate(startOfDayAfter.getDate() + 1)
  const out: ReturnBuckets = { today: 0, tomorrow: 0, later: 0 }
  for (const due of dues) {
    if (due < startOfTomorrow) out.today++
    else if (due < startOfDayAfter) out.tomorrow++
    else out.later++
  }
  return out
}

/** Average seconds per card from the last ratings; a default until there is data. */
export function secondsPerCard(durations: readonly number[], fallback = 15): number {
  const recent = durations.slice(-10)
  if (recent.length < 3) return fallback
  return recent.reduce((a, b) => a + b, 0) / recent.length
}
