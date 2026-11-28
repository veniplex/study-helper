import "server-only"
import { cache } from "react"
import { eq } from "drizzle-orm"
import { db } from "@/db"
import { userPrefs } from "@/db/schema"
import { dayKeyInZone, isValidTimeZone } from "@/lib/today"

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
 * the server's zone while the browser has not reported one yet.
 */
export async function getUserToday(userId: string): Promise<string> {
  return dayKeyInZone(new Date(), await getUserTimeZone(userId))
}
