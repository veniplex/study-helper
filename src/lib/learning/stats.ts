/**
 * Learning-statistics helpers (pure — see stats.test.ts).
 * Activity = flashcard reviews, finished quiz attempts, logged study sessions.
 */

export type HeatmapCell = { date: string; count: number }

/** Format a Date as local ISO day (YYYY-MM-DD). */
export function toDayKey(d: Date): string {
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, "0")
  const day = String(d.getDate()).padStart(2, "0")
  return `${y}-${m}-${day}`
}

function addDays(day: string, delta: number): string {
  // "YYYY-MM-DD" is the day-key format; a malformed key still yields an Invalid
  // Date via NaN parts, exactly as before.
  const [y = NaN, m = NaN, d = NaN] = day.split("-").map(Number)
  const date = new Date(y, m - 1, d + delta)
  return toDayKey(date)
}

/**
 * Current streak in days: consecutive active days ending today or yesterday
 * (a streak survives until a full day was missed).
 */
export function computeStreak(activeDays: Iterable<string>, today: string): number {
  const set = new Set(activeDays)
  let cursor = set.has(today) ? today : addDays(today, -1)
  let streak = 0
  while (set.has(cursor)) {
    streak++
    cursor = addDays(cursor, -1)
  }
  return streak
}

/**
 * Heatmap grid for the last `weeks` weeks ending today, oldest first.
 * Cells outside the activity map get count 0.
 */
export function buildHeatmap(
  counts: ReadonlyMap<string, number>,
  today: string,
  weeks = 26
): HeatmapCell[] {
  const days = weeks * 7
  const cells: HeatmapCell[] = []
  for (let i = days - 1; i >= 0; i--) {
    const date = addDays(today, -i)
    cells.push({ date, count: counts.get(date) ?? 0 })
  }
  return cells
}

/** Merge per-source day counts into one map. */
export function mergeDayCounts(...sources: ReadonlyMap<string, number>[]): Map<string, number> {
  const merged = new Map<string, number>()
  for (const source of sources) {
    for (const [day, count] of source) {
      merged.set(day, (merged.get(day) ?? 0) + count)
    }
  }
  return merged
}

/** Count occurrences per day (server-local days unless `keyOf` maps a Date to a day key). */
export function countByDay(
  dates: Iterable<Date>,
  keyOf: (d: Date) => string = toDayKey
): Map<string, number> {
  const counts = new Map<string, number>()
  for (const d of dates) {
    const key = keyOf(d)
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  return counts
}

/** Sum of minutes for sessions started within the last 7 days (inclusive today). */
export function minutesLast7Days(
  sessions: readonly { startedAt: Date; durationMinutes: number }[],
  today: string,
  keyOf: (d: Date) => string = toDayKey
): number {
  const from = addDays(today, -6)
  return sessions
    .filter((s) => {
      const day = keyOf(s.startedAt)
      return day >= from && day <= today
    })
    .reduce((sum, s) => sum + s.durationMinutes, 0)
}

/**
 * Study minutes per weekday of the week that contains `today`, Monday first (7 values,
 * days after today are 0). Pure: `keyOf` maps a timestamp to its day key in the user's zone.
 */
export function weekMinutesByDay(
  sessions: readonly { startedAt: Date; durationMinutes: number }[],
  today: string,
  keyOf: (d: Date) => string = toDayKey
): number[] {
  const [y = NaN, m = NaN, d = NaN] = today.split("-").map(Number)
  const weekday = (new Date(Date.UTC(y, m - 1, d)).getUTCDay() + 6) % 7
  const monday = addDays(today, -weekday)
  const out = Array.from({ length: 7 }, () => 0)
  for (const s of sessions) {
    const day = keyOf(s.startedAt)
    if (day < monday || day > today) continue
    const index = Math.round(
      (Date.parse(`${day}T00:00:00Z`) - Date.parse(`${monday}T00:00:00Z`)) / 86_400_000
    )
    if (index >= 0 && index < 7) out[index] = (out[index] ?? 0) + s.durationMinutes
  }
  return out
}

/**
 * Same as `minutesLast7Days`, over minutes already summed per local day (the
 * server aggregates in SQL instead of loading every session).
 */
export function minutesLast7DaysFromDays(byDay: ReadonlyMap<string, number>, today: string): number {
  const from = addDays(today, -6)
  let sum = 0
  for (const [day, minutes] of byDay) if (day >= from && day <= today) sum += minutes
  return sum
}

/** Same as `weekMinutesByDay`, over minutes already summed per local day. */
export function weekMinutesByDayFromDays(byDay: ReadonlyMap<string, number>, today: string): number[] {
  const [y = NaN, m = NaN, d = NaN] = today.split("-").map(Number)
  const weekday = (new Date(Date.UTC(y, m - 1, d)).getUTCDay() + 6) % 7
  const monday = addDays(today, -weekday)
  const out = Array.from({ length: 7 }, () => 0)
  for (const [day, minutes] of byDay) {
    if (day < monday || day > today) continue
    const index = Math.round((Date.parse(`${day}T00:00:00Z`) - Date.parse(`${monday}T00:00:00Z`)) / 86_400_000)
    if (index >= 0 && index < 7) out[index] = (out[index] ?? 0) + minutes
  }
  return out
}
