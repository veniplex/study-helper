import { describe, expect, it } from "vitest"
import type { CoursePlan, PlannedTask } from "./backwards"
import { planBackwards } from "./backwards"
import { capacityMinutesByDay, freeDays, takeBlocks } from "./capacity"
import { missedOf, snapshotOf, summarizeRebalance } from "./rebalance"
import { buildTimeline, buildUnifiedDays, buildWeeks, phaseProgress, type LegacySessionRow } from "./unified"
import {
  minutesLast7Days,
  minutesLast7DaysFromDays,
  weekMinutesByDay,
  weekMinutesByDayFromDays,
} from "@/lib/learning/stats"

const weekly = [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, from: "18:00", to: "20:00" }))

describe("capacity per day", () => {
  const base = { today: "2026-03-02", end: "2026-03-08", weekly, blocked: [], busy: [], pinned: [] }

  it("is the availability minus blackouts, busy calendar time and fixed blocks", () => {
    const days = capacityMinutesByDay({
      ...base,
      blocked: [{ date: "2026-03-03", from: null, to: null }, { date: "2026-03-04", from: "19:00", to: "20:00" }],
      busy: [{ date: "2026-03-05", from: "18:00", to: "18:30" }],
      pinned: [{ date: "2026-03-06", startTime: "18:00", durationMinutes: 45 }],
    })
    expect(days.map((d) => d.minutes)).toEqual([120, 0, 60, 90, 75, 120, 120])
  })

  it("removes the part of today that has passed", () => {
    expect(freeDays({ ...base, nowMinutes: 18 * 60 + 30 })[0]!.minutes).toBe(90)
    expect(freeDays({ ...base, nowMinutes: 21 * 60 })[0]!.minutes).toBe(0)
  })

  it("applies a per-week cap proportionally", () => {
    const days = capacityMinutesByDay({ ...base, weekOverrides: { "2026-W10": 4 * 60 } })
    expect(days.reduce((s, d) => s + d.minutes, 0)).toBe(240)
  })

  it("cuts calendar blocks out of the free time without overlap", () => {
    const free = [{ start: 18 * 60, end: 20 * 60 }]
    expect(takeBlocks(free, 45)).toEqual([{ start: 1080, minutes: 45 }])
    expect(takeBlocks(free, 30)).toEqual([{ start: 1125, minutes: 30 }])
    expect(takeBlocks(free, 200)).toEqual([{ start: 1155, minutes: 45 }]) // only what is left
  })
})

describe("rebalance summary", () => {
  const course = {
    moduleId: "m",
    goalId: "g",
    examDate: "2026-03-30",
    format: "written" as const,
    mockMinutes: 60,
    topics: [
      { id: "a", title: "A", weight: 5, prerequisites: [], order: 0, learnMin: 300, simulateMin: 0, elementsToIntroduce: 10 },
      { id: "b", title: "B", weight: 5, prerequisites: ["a"], order: 1, learnMin: 300, simulateMin: 0, elementsToIntroduce: 10 },
    ],
    dueCounts: {},
    secondsPerReview: 30,
  }
  const days = (from: number, n: number) =>
    Array.from({ length: n }, (_, i) => ({ date: new Date(Date.parse("2026-03-02T00:00:00Z") + (from + i) * 86_400_000).toISOString().slice(0, 10), minutes: 120 }))
  const plan = (from: number) => planBackwards({ today: days(from, 1)[0]!.date, days: days(from, 28 - from), courses: [course] })

  it("describes a first plan, an unchanged re-run and a rebalance after missed days", () => {
    const p0 = plan(0)
    const first = summarizeRebalance({ before: null, after: p0, from: "2026-03-02", at: new Date("2026-03-02T08:00:00Z"), reason: "manual" })
    expect(first.code).toBe("first_plan")
    const same = summarizeRebalance({ before: snapshotOf(p0, "2026-03-02"), after: p0, from: "2026-03-02", at: new Date(), reason: "daily" })
    expect(same.code).toBe("nothing_changed")
    expect(same.changed).toBe(false)

    const p3 = plan(3)
    const after = summarizeRebalance({
      before: snapshotOf(p0, "2026-03-05"),
      after: p3,
      from: "2026-03-05",
      at: new Date(),
      reason: "missed_days",
      missedDays: 3,
      missedMin: 60,
    })
    expect(after.reason).toBe("missed_days")
    expect(after.missedDays).toBe(3)
    expect(after.nothingDropped).toBe(true)
    expect(after.code).toBe("days_longer")
    expect(after.avgDayDeltaMin).toBeGreaterThan(0)
  })

  it("reports dropped topics and shortfall when the plan no longer fits", () => {
    const p0 = plan(0)
    const tiny = planBackwards({ today: "2026-03-02", days: days(0, 5).map((d) => ({ ...d, minutes: 30 })), courses: [{ ...course, examDate: "2026-03-07" }] })
    const s = summarizeRebalance({ before: snapshotOf(p0, "2026-03-02"), after: tiny, from: "2026-03-02", at: new Date(), reason: "inputs_changed" })
    expect(s.code).toBe("shortfall")
    expect(s.shortfallMin).toBeGreaterThan(0)
    expect(s.nothingDropped).toBe(false)
    expect(s.droppedTopics.length).toBeGreaterThan(0)
    expect(s.movedExams).toEqual([{ moduleId: "m", from: "2026-03-30", to: "2026-03-07" }])
  })

  it("counts missed days from past plan days", () => {
    expect(
      missedOf(
        [
          { date: "2026-03-01", plannedMin: 60, doneMin: 60 },
          { date: "2026-03-02", plannedMin: 60, doneMin: 20 },
          { date: "2026-03-03", plannedMin: 30, doneMin: 0 },
        ],
        "2026-03-04"
      )
    ).toEqual({ missedDays: 2, missedMin: 70 })
  })
})

describe("unified read model: one concept course and one legacy course", () => {
  const task = (over: Partial<PlannedTask>): PlannedTask => ({
    id: "c:2026-03-02:learn_topic:t1",
    kind: "learn",
    type: "learn_topic",
    phase: "learn",
    moduleId: "c",
    topicId: "t1",
    title: "Topic one",
    minutes: 30,
    done: false,
    ...over,
  })
  const sessions: LegacySessionRow[] = [
    { id: "s1", date: "2026-03-02", startTime: "18:00", durationMinutes: 60, done: true, moduleId: "l", origin: "sessions", tasks: [{ id: "pt1", title: "Read chapter", done: true, sourceKind: "manual" }] },
    { id: "s2", date: "2026-03-03", startTime: "18:00", durationMinutes: 90, done: false, moduleId: "l", origin: "sessions", tasks: [{ id: "pt2", title: "Abgabe: Blatt 1", done: false, sourceKind: "assignment" }] },
    // A calendar block projected from the backwards plan must not be listed twice.
    { id: "s3", date: "2026-03-02", startTime: "19:00", durationMinutes: 30, done: false, moduleId: "c", origin: "backwards", tasks: [] },
  ]
  const days = buildUnifiedDays({
    planDays: [
      { date: "2026-03-02", tasks: [task({ id: "c:2026-03-02:review:daily", type: "review", kind: "consolidate", phase: "consolidate", topicId: null, title: null, minutes: 10 }), task({})] },
      { date: "2026-03-03", tasks: [task({ id: "c:2026-03-03:mock_exam:0", type: "mock_exam", kind: "simulate", phase: "simulate", topicId: null, title: null, minutes: 60, done: true })] },
    ],
    sessions,
    courseNames: new Map([["c", "Concept"], ["l", "Legacy"]]),
  })

  it("lists tasks of both kinds per day with planned and done minutes", () => {
    expect(days.map((d) => d.date)).toEqual(["2026-03-02", "2026-03-03"])
    const d0 = days[0]!
    expect(d0.tasks.map((t) => t.kind)).toEqual(["legacy_session", "review", "learn_topic"])
    expect(d0.plannedMin).toBe(60 + 10 + 30)
    expect(d0.doneMin).toBe(60)
    expect(d0.tasks.find((t) => t.kind === "legacy_session")!.subtasks).toEqual([{ id: "pt1", title: "Read chapter", done: true, assignment: false }])
    const d1 = days[1]!
    expect(d1.tasks.map((t) => [t.kind, t.courseName])).toEqual([["assignment", "Legacy"], ["mock_exam", "Concept"]])
    expect(d1.doneMin).toBe(60)
    expect(days.flatMap((d) => d.tasks).some((t) => t.sessionId === "s3")).toBe(false)
  })

  it("builds WeekBars with seven Monday-first bars", () => {
    const weeks = buildWeeks(days, "2026-03-02", "2026-03-08")
    expect(weeks).toHaveLength(1)
    expect(weeks[0]!.weekStart).toBe("2026-03-02")
    expect(weeks[0]!.bars.map((b) => b.plannedMin)).toEqual([100, 150, 0, 0, 0, 0, 0])
    expect(weeks[0]!.bars.map((b) => b.doneMin)).toEqual([60, 60, 0, 0, 0, 0, 0])
  })

  it("builds the PhaseTimeline with progress and state", () => {
    const plan: CoursePlan = {
      moduleId: "c",
      goalId: "g",
      examDate: "2026-03-30",
      status: "on_track",
      startTarget: "2026-03-02",
      phases: [
        { phase: "learn", from: "2026-03-02", to: "2026-03-12", plannedMin: 100, requiredMin: 100 },
        { phase: "simulate", from: "2026-03-20", to: "2026-03-26", plannedMin: 60, requiredMin: 60 },
        { phase: "taper", from: "2026-03-28", to: "2026-03-29", plannedMin: 10, requiredMin: 10 },
      ],
      required: { learn: 100, review: 0, simulate: 60, total: 160 },
      plannedMin: 170,
      availableMin: 1000,
      availableDays: 20,
      shortfall: null,
    }
    const tl = buildTimeline(plan, { introducedShare: 0.4, readiness: 0.7, simulateDoneMin: 30, simulateTotalMin: 60 }, "2026-03-13")
    expect(tl.map((p) => [p.phase, p.state, p.progress])).toEqual([
      ["learn", "done", 0.4],
      ["simulate", "upcoming", 0.5],
      ["taper", "upcoming", 0],
    ])
    expect(phaseProgress({ phase: "taper", from: "2026-03-28", to: "2026-03-29" }, { introducedShare: 0, readiness: null, simulateDoneMin: 0, simulateTotalMin: 0 }, "2026-03-28")).toBe(0.5)
  })
})

describe("stats from per-day sums equal the 1.x row-based helpers", () => {
  const sessions = [
    { startedAt: new Date("2026-03-02T08:00:00Z"), durationMinutes: 25 },
    { startedAt: new Date("2026-03-02T22:30:00Z"), durationMinutes: 30 },
    { startedAt: new Date("2026-02-28T10:00:00Z"), durationMinutes: 45 },
    { startedAt: new Date("2026-02-20T10:00:00Z"), durationMinutes: 60 },
  ]
  const keyOf = (d: Date) => d.toISOString().slice(0, 10)
  const byDay = new Map<string, number>()
  for (const s of sessions) byDay.set(keyOf(s.startedAt), (byDay.get(keyOf(s.startedAt)) ?? 0) + s.durationMinutes)
  it("minutes of the last 7 days and per weekday", () => {
    for (const today of ["2026-03-02", "2026-03-04", "2026-03-08"]) {
      expect(minutesLast7DaysFromDays(byDay, today)).toBe(minutesLast7Days(sessions, today, keyOf))
      expect(weekMinutesByDayFromDays(byDay, today)).toEqual(weekMinutesByDay(sessions, today, keyOf))
    }
  })
})
