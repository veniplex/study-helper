"use server"

import { revalidatePath } from "next/cache"
import { and, eq, isNull } from "drizzle-orm"
import { db } from "@/db"
import { assignment, userPrefs } from "@/db/schema"
import { requireSession } from "@/lib/auth/session"
import { logAudit } from "@/lib/audit"
import { isValidTimeZone } from "@/lib/today"

/**
 * Stores the browser's IANA time zone in `user_prefs.time_zone`, once: only when none is
 * saved yet, so a zone the user (or an admin script) set deliberately is never overwritten.
 * Returns whether a value was written, so the caller can refresh "today".
 */
export async function saveTimeZoneOnce(timeZone: string) {
  const session = await requireSession()
  if (!isValidTimeZone(timeZone)) return { saved: false as const }
  const inserted = await db
    .insert(userPrefs)
    .values({ userId: session.user.id, timeZone })
    .onConflictDoNothing()
    .returning({ userId: userPrefs.userId })
  if (inserted.length > 0) return { saved: true as const }
  const updated = await db
    .update(userPrefs)
    .set({ timeZone })
    .where(and(eq(userPrefs.userId, session.user.id), isNull(userPrefs.timeZone)))
    .returning({ userId: userPrefs.userId })
  return { saved: updated.length > 0 }
}

/** Checks an open assignment off from Today (marks it submitted) or reopens it. */
export async function setAssignmentSubmitted(assignmentId: string, submitted: boolean) {
  const session = await requireSession()
  const before = await db.query.assignment.findFirst({
    where: and(eq(assignment.id, assignmentId), eq(assignment.userId, session.user.id)),
  })
  if (!before) throw new Error("Not found")
  const status = submitted ? "submitted" : "open"
  await db.update(assignment).set({ status }).where(eq(assignment.id, assignmentId))
  await logAudit({
    userId: session.user.id,
    operation: "update",
    entityType: "assignment",
    entityId: assignmentId,
    entityLabel: before.title,
    before,
    after: { ...before, status },
  })
  revalidatePath("/", "layout")
  return { ok: true as const }
}
