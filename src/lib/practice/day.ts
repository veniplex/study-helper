/**
 * The learner's local "today" as an instant window (pure, see day.test.ts).
 *
 * `user_prefs.time_zone` holds an IANA zone; null or an unknown name means the
 * server's zone (data-model doc). The window is [start, end): `start` is the
 * first instant at which the local calendar date becomes `dayKey`, `end` the
 * first instant of the next local date. Days are 23, 24 or 25 hours long
 * around DST changes, and a day whose midnight is skipped (DST at 00:00, e.g.
 * America/Santiago) starts at the first instant that exists (01:00 local).
 *
 * Other "today" helpers (the dashboard's) can delegate here.
 */

export type DayWindow = {
  /** Local calendar date, "YYYY-MM-DD". */
  dayKey: string
  /** Inclusive start instant. */
  start: Date
  /** Exclusive end instant (start of the next local day). */
  end: Date
  /** The zone actually used. */
  timeZone: string
}

const formatters = new Map<string, Intl.DateTimeFormat>()

function formatter(timeZone: string): Intl.DateTimeFormat {
  let f = formatters.get(timeZone)
  if (!f) {
    f = new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    })
    formatters.set(timeZone, f)
  }
  return f
}

/** The given zone when the runtime knows it, else the server's zone. */
export function resolveZone(timeZone: string | null | undefined): string {
  if (timeZone) {
    try {
      formatter(timeZone)
      return timeZone
    } catch {
      /* unknown zone: fall through */
    }
  }
  return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC"
}

/** Local calendar date of an instant in a zone ("YYYY-MM-DD"). */
export function localDayKey(at: Date, timeZone: string | null | undefined): string {
  const parts = formatter(resolveZone(timeZone)).formatToParts(at)
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? ""
  return `${get("year")}-${get("month")}-${get("day")}`
}

const MS_PER_DAY = 86_400_000

/** Day key `days` after `key` (calendar arithmetic, zone independent). */
export function shiftDayKey(key: string, days: number): string {
  return new Date(Date.parse(`${key}T00:00:00Z`) + days * MS_PER_DAY).toISOString().slice(0, 10)
}

/**
 * First instant whose local date (in `zone`) is ≥ `key`. Binary search over
 * milliseconds in a window that covers every UTC offset (−12 … +14 h), so it
 * is exact for any zone and any DST rule.
 */
export function startOfLocalDay(key: string, timeZone: string | null | undefined): Date {
  const zone = resolveZone(timeZone)
  const utcMidnight = Date.parse(`${key}T00:00:00Z`)
  let lo = utcMidnight - 15 * 3_600_000 // local date here is < key for every zone
  let hi = utcMidnight + 15 * 3_600_000 // local date here is ≥ key for every zone
  while (hi - lo > 1) {
    const mid = Math.floor((lo + hi) / 2)
    if (localDayKey(new Date(mid), zone) >= key) hi = mid
    else lo = mid
  }
  return new Date(hi)
}

/** The local day containing `now` in `timeZone`. */
export function localDayWindow(timeZone: string | null | undefined, now: Date = new Date()): DayWindow {
  const zone = resolveZone(timeZone)
  const dayKey = localDayKey(now, zone)
  return {
    dayKey,
    start: startOfLocalDay(dayKey, zone),
    end: startOfLocalDay(shiftDayKey(dayKey, 1), zone),
    timeZone: zone,
  }
}
