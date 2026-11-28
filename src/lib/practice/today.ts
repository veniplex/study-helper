/**
 * The Today session queue (concept 8.2 `GET /today`), pure part. The loader
 * is today-server.ts. Deterministic, no AI: works with the model switched off.
 *
 * Content, for the learner's local today [start, end) (`localDayWindow`):
 * - review: memory states due before the end of today (learned elements; for
 *   migrated 1.x cards also never-reviewed ones, because 1.x showed new cards
 *   as due), with the item or unit that practises them;
 * - new: elements/units the plan scheduled for today (injected by the
 *   caller — the plan integration point);
 * - legacy_card: 1.x flashcards due today that the migration has not copied
 *   yet, so the queue is complete during the transition. A card is either
 *   migrated or legacy, never both.
 * Order: courses by exam proximity (nearest upcoming exam first, no exam
 * last), then by overdue-ness (oldest due first); inside a course, topics by
 * their most overdue entry; reviews before new material. Ties break on ids.
 */
import type { ItemKind } from "@/lib/model"
import { estimateSeconds, NEW_ELEMENT_SECONDS, NEW_UNIT_SECONDS, type DurationStat, type EntryKind } from "./duration"

export type DueReview = {
  knowledgeElementId: string
  itemId: string | null
  itemKind: ItemKind | null
  unitId: string | null
  moduleId: string | null
  topicId: string | null
  due: Date
  state: number
}

export type LegacyDueCard = { cardId: string; deckId: string; moduleId: string | null; due: Date }

/** What the plan scheduled as new material for today. */
export type PlannedNew = {
  moduleId: string | null
  topicId?: string | null
  knowledgeElementId?: string | null
  unitId?: string | null
  /** The plan's own estimate; otherwise the defaults of duration.ts. */
  minutes?: number | null
}

export type TodayEntry =
  | {
      kind: "review"
      knowledgeElementId: string
      itemId: string | null
      itemKind: ItemKind | null
      unitId: string | null
      moduleId: string | null
      topicId: string | null
      due: string
      /** Days past due (negative: due later today). */
      overdueDays: number
      seconds: number
    }
  | {
      kind: "new"
      knowledgeElementId: string | null
      unitId: string | null
      moduleId: string | null
      topicId: string | null
      seconds: number
    }
  | {
      kind: "legacy_card"
      cardId: string
      deckId: string
      moduleId: string | null
      topicId: null
      due: string
      overdueDays: number
      seconds: number
    }

export type TodayTopicGroup = { topicId: string | null; entries: TodayEntry[]; seconds: number }

export type TodayCourseGroup = {
  moduleId: string | null
  /** Nearest upcoming exam (local date), null = none. */
  examDate: string | null
  daysToExam: number | null
  topics: TodayTopicGroup[]
  seconds: number
}

export type TodayQueue = {
  day: string
  timeZone: string
  groups: TodayCourseGroup[]
  totals: { entries: number; reviews: number; new: number; legacyCards: number; seconds: number; minutes: number }
}

export type DurationLookup = {
  /** Median per item (by item id) or unit. */
  byOwner: ReadonlyMap<string, DurationStat>
  byKind: Partial<Record<EntryKind, DurationStat>>
}

const DAY = 86_400_000

function daysBetween(fromKey: string, toKey: string): number {
  return Math.round((Date.parse(`${toKey}T00:00:00Z`) - Date.parse(`${fromKey}T00:00:00Z`)) / DAY)
}

const overdue = (due: Date, now: Date) => Math.floor(((now.getTime() - due.getTime()) / DAY) * 100) / 100

export function buildTodayQueue(input: {
  dayKey: string
  timeZone: string
  now: Date
  reviews: readonly DueReview[]
  legacyCards: readonly LegacyDueCard[]
  planned?: readonly PlannedNew[]
  /** moduleId → nearest upcoming exam date (local "YYYY-MM-DD"). */
  exams: ReadonlyMap<string, string>
  durations: DurationLookup
}): TodayQueue {
  const { now, durations } = input
  const entries: { e: TodayEntry; sortDue: number; tie: string }[] = []

  for (const r of input.reviews) {
    const kind: EntryKind = r.itemKind === "card" ? "card" : r.itemKind === "question" ? "question" : "unit_block"
    const owner = r.itemId ?? r.unitId
    const seconds = estimateSeconds(kind, owner ? durations.byOwner.get(owner) : null, durations.byKind[kind])
    entries.push({
      e: {
        kind: "review",
        knowledgeElementId: r.knowledgeElementId,
        itemId: r.itemId,
        itemKind: r.itemKind,
        unitId: r.unitId,
        moduleId: r.moduleId,
        topicId: r.topicId,
        due: r.due.toISOString(),
        overdueDays: overdue(r.due, now),
        seconds,
      },
      sortDue: r.due.getTime(),
      tie: `e:${r.knowledgeElementId}`,
    })
  }
  for (const c of input.legacyCards) {
    entries.push({
      e: {
        kind: "legacy_card",
        cardId: c.cardId,
        deckId: c.deckId,
        moduleId: c.moduleId,
        topicId: null,
        due: c.due.toISOString(),
        overdueDays: overdue(c.due, now),
        seconds: estimateSeconds("card", null, durations.byKind.card),
      },
      sortDue: c.due.getTime(),
      tie: `c:${c.cardId}`,
    })
  }
  for (const [i, p] of (input.planned ?? []).entries()) {
    const seconds =
      p.minutes != null && p.minutes > 0
        ? Math.round(p.minutes * 60)
        : p.unitId
          ? NEW_UNIT_SECONDS
          : NEW_ELEMENT_SECONDS
    entries.push({
      e: {
        kind: "new",
        knowledgeElementId: p.knowledgeElementId ?? null,
        unitId: p.unitId ?? null,
        moduleId: p.moduleId,
        topicId: p.topicId ?? null,
        seconds,
      },
      // New material after every review of its topic, in plan order.
      sortDue: Number.MAX_SAFE_INTEGER,
      tie: `n:${String(i).padStart(6, "0")}`,
    })
  }

  entries.sort((a, b) => a.sortDue - b.sortDue || (a.tie < b.tie ? -1 : a.tie > b.tie ? 1 : 0))

  const byModule = new Map<string | null, Map<string | null, TodayEntry[]>>()
  const firstDue = new Map<string | null, number>()
  for (const { e, sortDue } of entries) {
    let topics = byModule.get(e.moduleId)
    if (!topics) byModule.set(e.moduleId, (topics = new Map()))
    const list = topics.get(e.topicId) ?? []
    list.push(e)
    topics.set(e.topicId, list)
    if (!firstDue.has(e.moduleId)) firstDue.set(e.moduleId, sortDue)
  }

  const groups: TodayCourseGroup[] = [...byModule.entries()].map(([moduleId, topics]) => {
    const examDate = moduleId ? (input.exams.get(moduleId) ?? null) : null
    const topicGroups = [...topics.entries()].map(([topicId, list]) => ({
      topicId,
      entries: list,
      seconds: list.reduce((s, x) => s + x.seconds, 0),
    }))
    return {
      moduleId,
      examDate,
      daysToExam: examDate ? daysBetween(input.dayKey, examDate) : null,
      topics: topicGroups,
      seconds: topicGroups.reduce((s, t) => s + t.seconds, 0),
    }
  })
  groups.sort((a, b) => {
    const ea = a.daysToExam ?? Number.MAX_SAFE_INTEGER
    const eb = b.daysToExam ?? Number.MAX_SAFE_INTEGER
    if (ea !== eb) return ea - eb
    const da = firstDue.get(a.moduleId)!
    const db = firstDue.get(b.moduleId)!
    if (da !== db) return da - db
    if (a.moduleId === b.moduleId) return 0
    if (a.moduleId == null) return 1
    if (b.moduleId == null) return -1
    return a.moduleId < b.moduleId ? -1 : 1
  })

  const seconds = groups.reduce((s, g) => s + g.seconds, 0)
  const all = groups.flatMap((g) => g.topics.flatMap((t) => t.entries))
  return {
    day: input.dayKey,
    timeZone: input.timeZone,
    groups,
    totals: {
      entries: all.length,
      reviews: all.filter((e) => e.kind === "review").length,
      new: all.filter((e) => e.kind === "new").length,
      legacyCards: all.filter((e) => e.kind === "legacy_card").length,
      seconds,
      minutes: Math.ceil(seconds / 60),
    },
  }
}
