import "server-only"
import { sql } from "drizzle-orm"
import { db } from "@/db"
import { localDayWindow, resolveZone } from "./day"
import { getUserTimeZoneSetting } from "./readiness-server"
import { ITEM_PRACTISABLE } from "./today-server"

/**
 * Stats continuity across the 1.x → 2.0 migration. Activity is read from
 * `attempt` plus the 1.x `review_log` / `answer_log` rows that have no attempt
 * yet. A legacy row and its attempt share the key `review_log:<id>` /
 * `answer_log:<id>` (migration job and dual-write alike), so the union never
 * counts a review twice and never drops one, whatever the migration progress.
 * Aggregated in SQL, bucketed by the learner's local day
 * (`AT TIME ZONE user_prefs.time_zone`, DST-correct).
 *
 * Unit-level attempts (owner unit, block null) are run summaries written by
 * `completeUnit`, not activity, and are not counted.
 */
export type DailyActivity = {
  day: string
  /** Card reviews: attempts on card items + not-yet-migrated review_log rows. */
  reviews: number
  /** Answers to questions, unit blocks and checks + not-yet-migrated answer_log rows. */
  answers: number
  total: number
}

export async function getDailyActivity(
  userId: string,
  opts: { from: Date; to?: Date; timeZone?: string | null }
): Promise<DailyActivity[]> {
  const tz = resolveZone(opts.timeZone === undefined ? await getUserTimeZoneSetting(userId) : opts.timeZone)
  const before = (col: string) =>
    opts.to ? sql`AND ${sql.raw(col)} < ${opts.to.toISOString()}::timestamptz` : sql``
  const rows = (await db.execute(sql`
    SELECT to_char((x.t AT TIME ZONE ${tz})::date, 'YYYY-MM-DD') AS day,
           count(*) FILTER (WHERE x.k = 'review')::int AS reviews,
           count(*) FILTER (WHERE x.k = 'answer')::int AS answers
    FROM (
      SELECT a.attempted_at AS t,
             CASE WHEN i.kind = 'card' THEN 'review' ELSE 'answer' END AS k
      FROM attempt a
      LEFT JOIN item i ON a.owner_type = 'item' AND i.id = a.owner_id
      WHERE a.user_id = ${userId} AND a.attempted_at >= ${opts.from.toISOString()}::timestamptz ${before("a.attempted_at")}
        AND NOT (a.owner_type = 'unit' AND a.block_id IS NULL)
      UNION ALL
      SELECT r.reviewed_at, 'review' FROM review_log r
      WHERE r.user_id = ${userId} AND r.reviewed_at >= ${opts.from.toISOString()}::timestamptz ${before("r.reviewed_at")}
        AND NOT EXISTS (SELECT 1 FROM attempt a WHERE a.user_id = r.user_id AND a.idempotency_key = 'review_log:' || r.id)
      UNION ALL
      SELECT qa.started_at, 'answer' FROM answer_log al JOIN quiz_attempt qa ON qa.id = al.attempt_id
      WHERE qa.user_id = ${userId} AND qa.started_at >= ${opts.from.toISOString()}::timestamptz ${before("qa.started_at")}
        AND NOT EXISTS (SELECT 1 FROM attempt a WHERE a.user_id = qa.user_id AND a.idempotency_key = 'answer_log:' || al.id)
    ) x
    GROUP BY 1 ORDER BY 1
  `)) as unknown as { day: string; reviews: number; answers: number }[]
  return rows.map((r) => ({ day: r.day, reviews: r.reviews, answers: r.answers, total: r.reviews + r.answers }))
}

export type DueCounts = {
  /** Due now (1.x semantics: due ≤ now, new legacy cards included). */
  dueNow: number
  /** Due before the end of the learner's local today. */
  dueToday: number
  /** Per course (null = module-less decks). */
  byModule: { moduleId: string | null; dueNow: number; dueToday: number }[]
}

/**
 * Due counts from memory_state (practisable elements, as in the Today queue)
 * plus not-yet-migrated 1.x flashcards — without overlap.
 */
export async function getDueCounts(userId: string, opts: { now?: Date } = {}): Promise<DueCounts> {
  const now = opts.now ?? new Date()
  const win = localDayWindow(await getUserTimeZoneSetting(userId), now)
  const rows = (await db.execute(sql`
    SELECT x.module_id,
           count(*) FILTER (WHERE x.due <= ${now.toISOString()}::timestamptz)::int AS due_now,
           count(*)::int AS due_today
    FROM (
      SELECT ke.module_id, ms.due
      FROM memory_state ms JOIN knowledge_element ke ON ke.id = ms.knowledge_element_id
      WHERE ms.user_id = ${userId} AND ms.due < ${win.end.toISOString()}::timestamptz AND ke.status = 'ready'
        AND (ms.state <> 0 OR ke.origin = 'legacy')
        AND (EXISTS (SELECT 1 FROM item_element ie JOIN item i ON i.id = ie.item_id
                     WHERE ie.knowledge_element_id = ke.id AND ${ITEM_PRACTISABLE})
             OR EXISTS (SELECT 1 FROM item_element ie JOIN unit u ON u.id = ie.unit_id
                        WHERE ie.knowledge_element_id = ke.id AND u.status = 'ready'))
      UNION ALL
      SELECT d.module_id, f.due FROM flashcard f JOIN deck d ON d.id = f.deck_id
      WHERE d.user_id = ${userId} AND f.due < ${win.end.toISOString()}::timestamptz
        AND NOT EXISTS (SELECT 1 FROM item i WHERE i.legacy_ref = 'flashcard:' || f.id)
    ) x
    GROUP BY x.module_id
    ORDER BY x.module_id NULLS LAST
  `)) as unknown as { module_id: string | null; due_now: number; due_today: number }[]
  const byModule = rows.map((r) => ({ moduleId: r.module_id, dueNow: r.due_now, dueToday: r.due_today }))
  return {
    dueNow: byModule.reduce((s, r) => s + r.dueNow, 0),
    dueToday: byModule.reduce((s, r) => s + r.dueToday, 0),
    byModule,
  }
}

/**
 * Calibration (7.4 "flags the element for calibration stats"): the flag is
 * derived, not stored — attempts where the learner was "sure" and not fully
 * correct, per element. No schema needed.
 */
export async function getCalibrationFlags(
  userId: string,
  opts: { since?: Date } = {}
): Promise<{ knowledgeElementId: string; sureWrong: number; sureTotal: number }[]> {
  const since = opts.since ?? new Date(0)
  const rows = (await db.execute(sql`
    SELECT a.knowledge_element_id AS ke,
           count(*) FILTER (WHERE a.score < a.max_score)::int AS sure_wrong,
           count(*)::int AS sure_total
    FROM attempt a
    WHERE a.user_id = ${userId} AND a.confidence = 'sure' AND a.knowledge_element_id IS NOT NULL
      AND a.score IS NOT NULL AND a.max_score > 0 AND a.attempted_at >= ${since.toISOString()}::timestamptz
    GROUP BY 1 HAVING count(*) FILTER (WHERE a.score < a.max_score) > 0
    ORDER BY 2 DESC, 1
  `)) as unknown as { ke: string; sure_wrong: number; sure_total: number }[]
  return rows.map((r) => ({ knowledgeElementId: r.ke, sureWrong: r.sure_wrong, sureTotal: r.sure_total }))
}

/** Streak (consecutive active local days ending today or yesterday) from daily activity. */
export function streakFromActivity(days: readonly { day: string; total: number }[], todayKey: string): number {
  const active = new Set(days.filter((d) => d.total > 0).map((d) => d.day))
  const prev = (k: string) => new Date(Date.parse(`${k}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10)
  let cursor = active.has(todayKey) ? todayKey : prev(todayKey)
  let n = 0
  while (active.has(cursor)) {
    n++
    cursor = prev(cursor)
  }
  return n
}
