import "server-only"
import { sql } from "drizzle-orm"
import { db } from "@/db"
import type { ItemKind } from "@/lib/model"
import { localDayWindow } from "./day"
import type { DurationStat, EntryKind } from "./duration"
import { getUserTimeZoneSetting } from "./readiness-server"
import { buildTodayQueue, type DueReview, type LegacyDueCard, type PlannedNew, type TodayQueue } from "./today"

/** Upper bound per source; the queue reports what it left out. */
export const TODAY_MAX_ROWS = 1000

/**
 * SQL predicate: the item is practisable — `ready`, and for a migrated 1.x
 * card/question its legacy row still exists (a card deleted in 1.x after the
 * migration must not haunt the queue; the job's reconcile step retires it).
 */
export const ITEM_PRACTISABLE = sql.raw(`(
  i.status = 'ready' AND (
    i.legacy_ref IS NULL
    OR (i.legacy_ref LIKE 'flashcard:%' AND EXISTS (SELECT 1 FROM flashcard f WHERE f.id = substr(i.legacy_ref, 11)))
    OR (i.legacy_ref LIKE 'question:%' AND EXISTS (SELECT 1 FROM question q WHERE q.id = substr(i.legacy_ref, 10)))
  ))`)

type Rows<T> = T[]

async function dueReviews(userId: string, end: Date): Promise<DueReview[]> {
  const rows = (await db.execute(sql`
    SELECT ms.knowledge_element_id AS ke, ms.due, ms.state, ke.module_id, ke.topic_id,
           it.id AS item_id, it.kind AS item_kind, un.unit_id
    FROM memory_state ms
    JOIN knowledge_element ke ON ke.id = ms.knowledge_element_id
    LEFT JOIN LATERAL (
      SELECT i.id, i.kind FROM item_element ie JOIN item i ON i.id = ie.item_id
      WHERE ie.knowledge_element_id = ms.knowledge_element_id AND ${ITEM_PRACTISABLE}
      ORDER BY i.sort_order, i.id LIMIT 1
    ) it ON true
    LEFT JOIN LATERAL (
      SELECT u.id AS unit_id FROM item_element ie JOIN unit u ON u.id = ie.unit_id
      WHERE ie.knowledge_element_id = ms.knowledge_element_id AND u.status = 'ready'
      ORDER BY u.id LIMIT 1
    ) un ON true
    WHERE ms.user_id = ${userId}
      AND ms.due < ${end.toISOString()}::timestamptz
      AND ke.status = 'ready'
      AND (ms.state <> 0 OR ke.origin = 'legacy')
      AND (it.id IS NOT NULL OR un.unit_id IS NOT NULL)
    ORDER BY ms.due, ms.knowledge_element_id
    LIMIT ${TODAY_MAX_ROWS}
  `)) as unknown as Rows<{
    ke: string
    due: string | Date
    state: number
    module_id: string | null
    topic_id: string | null
    item_id: string | null
    item_kind: ItemKind | null
    unit_id: string | null
  }>
  return rows.map((r) => ({
    knowledgeElementId: r.ke,
    due: new Date(r.due),
    state: r.state,
    moduleId: r.module_id,
    topicId: r.topic_id,
    itemId: r.item_id,
    itemKind: r.item_kind,
    unitId: r.item_id ? null : r.unit_id,
  }))
}

async function legacyDueCards(userId: string, end: Date): Promise<LegacyDueCard[]> {
  const rows = (await db.execute(sql`
    SELECT f.id, f.deck_id, d.module_id, f.due
    FROM flashcard f JOIN deck d ON d.id = f.deck_id
    WHERE d.user_id = ${userId} AND f.due < ${end.toISOString()}::timestamptz
      AND NOT EXISTS (SELECT 1 FROM item i WHERE i.legacy_ref = 'flashcard:' || f.id)
    ORDER BY f.due, f.id
    LIMIT ${TODAY_MAX_ROWS}
  `)) as unknown as Rows<{ id: string; deck_id: string; module_id: string | null; due: string | Date }>
  return rows.map((r) => ({ cardId: r.id, deckId: r.deck_id, moduleId: r.module_id, due: new Date(r.due) }))
}

async function upcomingExams(userId: string, dayKey: string): Promise<Map<string, string>> {
  const rows = (await db.execute(sql`
    SELECT g.module_id, min(g.due_date)::text AS due
    FROM module_goal g
    JOIN module m ON m.id = g.module_id
    JOIN semester s ON s.id = m.semester_id
    JOIN degree_program p ON p.id = s.program_id
    WHERE p.user_id = ${userId} AND g.due_date >= ${dayKey}::date
    GROUP BY g.module_id
  `)) as unknown as Rows<{ module_id: string; due: string }>
  return new Map(rows.map((r) => [r.module_id, r.due]))
}

async function durationStats(userId: string, owners: string[], since: Date) {
  const kindRows = (await db.execute(sql`
    SELECT CASE WHEN a.owner_type = 'unit' THEN 'unit_block' ELSE i.kind END AS kind,
           percentile_cont(0.5) WITHIN GROUP (ORDER BY a.duration_ms) AS median, count(*)::int AS n
    FROM attempt a LEFT JOIN item i ON a.owner_type = 'item' AND i.id = a.owner_id
    WHERE a.user_id = ${userId} AND a.attempted_at >= ${since.toISOString()}::timestamptz
      AND a.duration_ms > 0 AND a.duration_ms <= 600000
      AND (a.owner_type = 'item' OR (a.owner_type = 'unit' AND a.block_id IS NOT NULL))
    GROUP BY 1
  `)) as unknown as Rows<{ kind: EntryKind | null; median: number; n: number }>
  const byKind: Partial<Record<EntryKind, DurationStat>> = {}
  for (const r of kindRows) if (r.kind) byKind[r.kind] = { medianMs: Number(r.median), samples: r.n }
  const byOwner = new Map<string, DurationStat>()
  if (owners.length > 0) {
    const ownerRows = (await db.execute(sql`
      SELECT a.owner_id, percentile_cont(0.5) WITHIN GROUP (ORDER BY a.duration_ms) AS median, count(*)::int AS n
      FROM attempt a
      WHERE a.user_id = ${userId} AND a.owner_id IN (${sql.join(owners.map((o) => sql`${o}`), sql`, `)})
        AND a.duration_ms > 0 AND a.duration_ms <= 600000
      GROUP BY a.owner_id
    `)) as unknown as Rows<{ owner_id: string; median: number; n: number }>
    for (const r of ownerRows) byOwner.set(r.owner_id, { medianMs: Number(r.median), samples: r.n })
  }
  return { byKind, byOwner }
}

/**
 * Today's queue for a user. `planned` is the plan integration point: the new
 * elements/units the plan scheduled for today (none until the plan package
 * provides them).
 */
export async function getTodayQueue(
  userId: string,
  opts: { now?: Date; planned?: readonly PlannedNew[] } = {}
): Promise<TodayQueue & { truncated: boolean }> {
  const now = opts.now ?? new Date()
  const win = localDayWindow(await getUserTimeZoneSetting(userId), now)
  const [reviews, legacyCards, exams] = await Promise.all([
    dueReviews(userId, win.end),
    legacyDueCards(userId, win.end),
    upcomingExams(userId, win.dayKey),
  ])
  const owners = [...new Set(reviews.map((r) => r.itemId ?? r.unitId).filter((x): x is string => !!x))]
  const durations = await durationStats(userId, owners, new Date(now.getTime() - 90 * 86_400_000))
  const queue = buildTodayQueue({
    dayKey: win.dayKey,
    timeZone: win.timeZone,
    now,
    reviews,
    legacyCards,
    planned: opts.planned ?? [],
    exams,
    durations,
  })
  return { ...queue, truncated: reviews.length >= TODAY_MAX_ROWS || legacyCards.length >= TODAY_MAX_ROWS }
}
