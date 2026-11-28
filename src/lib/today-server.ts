import "server-only"
import { cache } from "react"
import { eq } from "drizzle-orm"
import { db } from "@/db"
import { userPrefs } from "@/db/schema"
import { getPlannedForToday } from "@/lib/plan/unified-server"
import { localDayWindow } from "@/lib/practice/day"
import { getTodayQueue } from "@/lib/practice/today-server"
import { isValidTimeZone } from "@/lib/today"

export { getPlannedForToday }

/** The user's stored IANA zone, or null when none was saved yet (or it is invalid). */
export const getUserTimeZone = cache(async (userId: string): Promise<string | null> => {
  const prefs = await db.query.userPrefs.findFirst({
    where: eq(userPrefs.userId, userId),
    columns: { timeZone: true },
  })
  return isValidTimeZone(prefs?.timeZone) ? prefs.timeZone : null
})

/**
 * Today's date ("YYYY-MM-DD") for this user: in `user_prefs.time_zone`, falling back to
 * the server's zone while the browser has not reported one yet. The day boundary logic is
 * `localDayWindow` of the practice layer, so every screen agrees on what "today" is.
 */
export async function getUserToday(userId: string): Promise<string> {
  return localDayWindow(await getUserTimeZone(userId), new Date()).dayKey
}

/**
 * The Today session queue with the plan's new material for today: due memory
 * states (reviews), 1.x cards not migrated yet, and the learn/unit tasks
 * `plan_day` scheduled for today. Same result shape as `getTodayQueue`.
 */
export async function getTodayQueueWithPlan(userId: string, opts: { now?: Date } = {}) {
  const now = opts.now ?? new Date()
  const planned = await getPlannedForToday(userId, { now })
  return getTodayQueue(userId, { now, planned })
}
