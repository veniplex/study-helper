/**
 * "Today" in a user's own time zone (pure, see today.test.ts).
 *
 * A day key is a "YYYY-MM-DD" string. The server usually runs in UTC, so
 * `new Date().toISOString().slice(0, 10)` names yesterday for a student in Berlin right
 * after midnight and tomorrow for one in Los Angeles in the evening.
 */

/** True for an IANA zone the runtime knows ("Europe/Berlin"); false for null or junk. */
export function isValidTimeZone(timeZone: string | null | undefined): timeZone is string {
  if (!timeZone) return false
  try {
    new Intl.DateTimeFormat("en-US", { timeZone })
    return true
  } catch {
    return false
  }
}

/** The zone to use: the given one if valid, else the zone of the server. */
export function resolveTimeZone(timeZone: string | null | undefined): string {
  if (isValidTimeZone(timeZone)) return timeZone
  return Intl.DateTimeFormat().resolvedOptions().timeZone
}

/** The calendar day of `date` in `timeZone` (null or invalid: the server zone). */
export function dayKeyInZone(date: Date, timeZone?: string | null): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: resolveTimeZone(timeZone),
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date)
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? ""
  return `${get("year")}-${get("month")}-${get("day")}`
}

const MS_PER_DAY = 86_400_000

function parseKey(key: string): number {
  return Date.parse(`${key}T00:00:00Z`)
}

/** Day key `days` after (or before, if negative) `key`. */
export function addDaysToKey(key: string, days: number): string {
  return new Date(parseKey(key) + days * MS_PER_DAY).toISOString().slice(0, 10)
}

/** Whole days from `fromKey` to `toKey` (negative when `toKey` is earlier). */
export function daysBetweenKeys(fromKey: string, toKey: string): number {
  return Math.round((parseKey(toKey) - parseKey(fromKey)) / MS_PER_DAY)
}

/** Monday-first weekday of a day key: 0 = Monday, 6 = Sunday. */
export function weekdayOfKey(key: string): number {
  return (new Date(parseKey(key)).getUTCDay() + 6) % 7
}

/** The Monday of the week that contains `key`. */
export function mondayOfKey(key: string): string {
  return addDaysToKey(key, -weekdayOfKey(key))
}
