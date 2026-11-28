/**
 * When the daily-plan reminder is due (pure, see reminder-time.test.ts).
 *
 * The 1.x job fired once at 07:00 server time for everybody. The job now runs
 * every hour and a user is due once their own local clock has reached the
 * reminder hour (`user_prefs.time_zone`; none or an unknown name = the server
 * zone). "Not sent today" is decided by the caller from the user's local day
 * key (`dailyplan:<day>` claims), so a user is reminded exactly once per local
 * day, whatever the zone and across DST changes.
 */
import { localDayKey, resolveZone } from "@/lib/practice/day"

/** Local hour of the reminder; there is no per-user setting yet. */
export const DEFAULT_REMINDER_HOUR = 7

/** Hour of day (0-23) at `now` in `timeZone`. */
export function localHour(now: Date, timeZone: string | null | undefined): number {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: resolveZone(timeZone),
    hour: "2-digit",
    hourCycle: "h23",
  }).formatToParts(now)
  return Number(parts.find((p) => p.type === "hour")?.value ?? 0)
}

/** A reminder is a morning reminder: after this many hours past the reminder hour it is not sent any more. */
export const REMINDER_WINDOW_HOURS = 5

/**
 * True once the user's local time has reached the reminder hour, and for
 * REMINDER_WINDOW_HOURS after it (so a job that was down all morning, or a
 * plan created in the evening, does not produce a "good morning" at night).
 */
export function reminderDue(now: Date, timeZone: string | null | undefined, hour: number = DEFAULT_REMINDER_HOUR): boolean {
  const h = localHour(now, timeZone)
  return h >= hour && h < hour + REMINDER_WINDOW_HOURS
}

/**
 * The users to remind in this run: local time at or past the hour and not yet
 * reminded for their local day. `sentKeys` holds `<userId>|<dayKey>` of the
 * reminders already sent.
 */
export function usersDueNow(
  candidates: readonly { userId: string; timeZone: string | null }[],
  now: Date,
  sentKeys: ReadonlySet<string>,
  hour: number = DEFAULT_REMINDER_HOUR
): { userId: string; dayKey: string }[] {
  const out: { userId: string; dayKey: string }[] = []
  for (const c of candidates) {
    if (!reminderDue(now, c.timeZone, hour)) continue
    const dayKey = localDayKey(now, c.timeZone)
    if (sentKeys.has(`${c.userId}|${dayKey}`)) continue
    out.push({ userId: c.userId, dayKey })
  }
  return out
}
