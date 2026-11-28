/**
 * Forecast of the review load (pure, see backwards.test.ts). The plan does not
 * schedule individual reviews: it reserves a daily review budget from this
 * forecast, and the Today queue decides which memory states to show.
 *
 * Two sources of reviews:
 * 1. Existing memory states: each is due on its FSRS due date (an overdue one
 *    counts on the first plan day). After that review, follow-ups are expected
 *    after FOLLOW_UP_GAPS days (intervals grow roughly fourfold per success at
 *    the 90 % target retention).
 * 2. Elements the plan introduces: the first review comes the day after the
 *    introduction, then after INTRO_GAPS days (cumulative).
 * A review that falls on a day without study capacity is carried to the next
 * plan day; reviews after the last plan day (the exam) are dropped.
 *
 * Minutes = reviews x seconds per review (the learner's median when known).
 */
const DAY_MS = 86_400_000

/** Cumulative days after introduction at which an element is reviewed again. */
export const INTRO_GAPS = [1, 4, 11, 27] as const
/** Cumulative days after an existing due review at which it comes up again. */
export const FOLLOW_UP_GAPS = [4, 13, 35] as const

function dayNumber(key: string): number {
  return Math.round(Date.parse(`${key}T00:00:00Z`) / DAY_MS)
}

export type ForecastInput = {
  /** Plan days that have capacity, ascending ("YYYY-MM-DD"). */
  dates: readonly string[]
  /** Existing memory states per due day (local day key). Overdue days map to the first plan day. */
  dueCounts: Readonly<Record<string, number>>
  /** Elements the plan introduces per plan day. */
  introductions: Readonly<Record<string, number>>
  secondsPerReview: number
}

/** Expected review minutes per entry of `dates` (fractional). */
export function forecastReviewMinutes(input: ForecastInput): number[] {
  const { dates } = input
  const counts = new Array<number>(dates.length).fill(0)
  if (dates.length === 0) return counts
  const dayNums = dates.map(dayNumber)

  /** Index of the first plan day on or after calendar day `dn`; -1 after the last. */
  const slot = (dn: number): number => {
    let lo = 0
    let hi = dayNums.length
    while (lo < hi) {
      const mid = (lo + hi) >> 1
      if (dayNums[mid]! < dn) lo = mid + 1
      else hi = mid
    }
    return lo >= dayNums.length ? -1 : lo
  }
  const add = (dn: number, n: number) => {
    const i = slot(dn)
    if (i >= 0) counts[i]! += n
  }

  for (const [day, n] of Object.entries(input.dueCounts)) {
    if (n <= 0) continue
    const dn = Math.max(dayNumber(day), dayNums[0]!)
    add(dn, n)
    for (const gap of FOLLOW_UP_GAPS) add(dn + gap, n)
  }
  for (const [day, n] of Object.entries(input.introductions)) {
    if (n <= 0) continue
    const dn = dayNumber(day)
    for (const gap of INTRO_GAPS) add(dn + gap, n)
  }
  const perReview = Math.max(1, input.secondsPerReview) / 60
  return counts.map((c) => c * perReview)
}
