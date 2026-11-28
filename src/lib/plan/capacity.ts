/**
 * Study capacity per day (pure, see capacity.test.ts): what is left of the
 * learner's weekly availability after blackouts, busy calendar time and fixed
 * (pinned or done) sessions. Same rules as the 1.x scheduler, shaped for the
 * backwards planner (minutes per day) and for placing its tasks in the free
 * time of a day (calendar blocks).
 *
 * Day keys are local calendar dates ("YYYY-MM-DD"); the weekly windows are
 * local clock times, so no time zone arithmetic happens here. `nowMinutes`
 * (minutes since local midnight, today only) removes the part of today that
 * has already passed, so a rebalance in the afternoon does not plan the
 * morning.
 */
import { addDays, isoWeekKey, subtract, toMinutes, weekdayOf, type Interval } from "./scheduler"

export type CapacityInput = {
  /** First day (local). */
  today: string
  /** Last day, inclusive. */
  end: string
  weekly: { weekday: number; from: string; to: string }[]
  /** from=null blocks the whole day. */
  blocked: { date: string; from: string | null; to: string | null }[]
  busy: { date: string; from: string; to: string }[]
  pinned: { date: string; startTime: string; durationMinutes: number }[]
  /** ISO week key -> total study minutes that week ("this week I only have 4 h"). */
  weekOverrides?: Record<string, number>
  /** Minutes since local midnight, applied to `today` only. */
  nowMinutes?: number | null
}

export type DayFree = { date: string; intervals: Interval[]; minutes: number }

/** Hard stop against absurd horizons (one year). */
export const MAX_CAPACITY_DAYS = 366

const sum = (ivs: Interval[]) => ivs.reduce((s, i) => s + (i.end - i.start), 0)

export function freeDays(input: CapacityInput): DayFree[] {
  const avail = new Map<number, Interval[]>()
  for (const w of input.weekly) {
    const list = avail.get(w.weekday) ?? []
    list.push({ start: toMinutes(w.from), end: toMinutes(w.to) })
    avail.set(w.weekday, list)
  }
  const blockedBy = new Map<string, { whole: boolean; ivs: Interval[] }>()
  for (const b of input.blocked) {
    const e = blockedBy.get(b.date) ?? { whole: false, ivs: [] }
    if (b.from === null) e.whole = true
    else e.ivs.push({ start: toMinutes(b.from), end: toMinutes(b.to ?? "24:00") })
    blockedBy.set(b.date, e)
  }
  const busyBy = new Map<string, Interval[]>()
  for (const b of input.busy) {
    const list = busyBy.get(b.date) ?? []
    list.push({ start: toMinutes(b.from), end: toMinutes(b.to) })
    busyBy.set(b.date, list)
  }
  const pinnedBy = new Map<string, Interval[]>()
  for (const p of input.pinned) {
    const list = pinnedBy.get(p.date) ?? []
    list.push({ start: toMinutes(p.startTime), end: toMinutes(p.startTime) + p.durationMinutes })
    pinnedBy.set(p.date, list)
  }

  const out: DayFree[] = []
  let guard = 0
  for (let date = input.today; date <= input.end && guard++ < MAX_CAPACITY_DAYS; date = addDays(date, 1)) {
    const blocked = blockedBy.get(date)
    const base = avail.get(weekdayOf(date)) ?? []
    let intervals: Interval[] = []
    if (!blocked?.whole && base.length > 0) {
      const blockers = [...(blocked?.ivs ?? []), ...(busyBy.get(date) ?? []), ...(pinnedBy.get(date) ?? [])]
      if (date === input.today && input.nowMinutes != null && input.nowMinutes > 0) {
        blockers.push({ start: 0, end: input.nowMinutes })
      }
      intervals = subtract(base, blockers)
    }
    out.push({ date, intervals, minutes: sum(intervals) })
  }

  // Per-week caps: shrink the days of an over-full week proportionally.
  const overrides = input.weekOverrides
  if (overrides) {
    const byWeek = new Map<string, DayFree[]>()
    for (const d of out) {
      const wk = isoWeekKey(d.date)
      if (overrides[wk] == null) continue
      byWeek.set(wk, [...(byWeek.get(wk) ?? []), d])
    }
    for (const [wk, days] of byWeek) {
      const cap = Math.max(0, Math.floor(overrides[wk]!))
      const total = days.reduce((s, d) => s + d.minutes, 0)
      if (total <= cap) continue
      let left = cap
      for (const d of days) {
        const share = Math.min(d.minutes, Math.floor((d.minutes * cap) / total))
        d.minutes = share
        left -= share
      }
      // Hand the rounding remainder to the earliest days that can take it.
      for (const d of days) {
        if (left <= 0) break
        const room = sum(d.intervals) - d.minutes
        const give = Math.min(room, left)
        d.minutes += give
        left -= give
      }
    }
  }
  return out
}

/** Minutes per day as the planner wants them. */
export function capacityMinutesByDay(input: CapacityInput): { date: string; minutes: number }[] {
  return freeDays(input).map((d) => ({ date: d.date, minutes: d.minutes }))
}

/**
 * Cuts `minutes` out of a day's free intervals (earliest first), returning
 * calendar blocks. Mutates `free` (the consumed time is removed) so several
 * courses on one day never overlap. A request larger than any interval is
 * split into several blocks; whatever does not fit at all is dropped from
 * the calendar projection (the minutes stay in the plan).
 */
export function takeBlocks(free: Interval[], minutes: number): { start: number; minutes: number }[] {
  const blocks: { start: number; minutes: number }[] = []
  let left = minutes
  for (const iv of free) {
    if (left <= 0) break
    const room = iv.end - iv.start
    if (room < 5) continue
    const take = Math.min(room, left)
    blocks.push({ start: iv.start, minutes: take })
    iv.start += take
    left -= take
  }
  return blocks
}
