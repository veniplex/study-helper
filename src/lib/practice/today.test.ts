import { describe, expect, it } from "vitest"
import { estimateSeconds, medianDuration } from "./duration"
import { buildTodayQueue, type DueReview } from "./today"

describe("duration heuristic", () => {
  it("uses the item's own median, then the kind's, then the default", () => {
    expect(estimateSeconds("card")).toBe(20)
    expect(estimateSeconds("question")).toBe(45)
    expect(estimateSeconds("card", null, { medianMs: 12_000, samples: 5 })).toBe(12)
    expect(estimateSeconds("card", null, { medianMs: 12_000, samples: 4 })).toBe(20)
    expect(estimateSeconds("card", { medianMs: 30_000, samples: 3 }, { medianMs: 12_000, samples: 50 })).toBe(30)
    expect(estimateSeconds("card", { medianMs: 30_000, samples: 2 }, { medianMs: 12_000, samples: 50 })).toBe(12)
  })
  it("clamps to the kind's range", () => {
    expect(estimateSeconds("card", { medianMs: 1000, samples: 10 })).toBe(5)
    expect(estimateSeconds("card", { medianMs: 500_000, samples: 10 })).toBe(120)
  })
  it("takes the median of valid samples (no idle tabs)", () => {
    expect(medianDuration([1000, 3000, 2000, null, 0, 3_600_000])).toEqual({ medianMs: 2000, samples: 3 })
    expect(medianDuration([1000, 3000])).toEqual({ medianMs: 2000, samples: 2 })
    expect(medianDuration([])).toBeNull()
  })
})

describe("buildTodayQueue", () => {
  const now = new Date("2026-11-28T12:00:00Z")
  const d = (iso: string) => new Date(iso)
  const review = (id: string, moduleId: string | null, topicId: string | null, due: string): DueReview => ({
    knowledgeElementId: id,
    itemId: `i-${id}`,
    itemKind: "card",
    unitId: null,
    moduleId,
    topicId,
    due: d(due),
    state: 2,
  })
  const input = {
    dayKey: "2026-11-28",
    timeZone: "Europe/Berlin",
    now,
    reviews: [
      review("a1", "mA", "t1", "2026-11-27T12:00:00Z"),
      review("a2", "mA", "t2", "2026-11-20T12:00:00Z"),
      review("b1", "mB", "t9", "2026-11-01T12:00:00Z"),
      review("x1", null, null, "2026-10-01T12:00:00Z"),
    ],
    legacyCards: [{ cardId: "c1", deckId: "d1", moduleId: "mA", due: d("2026-11-28T18:00:00Z") }],
    planned: [{ moduleId: "mA", topicId: "t1", unitId: "u1" }, { moduleId: "mB", knowledgeElementId: "k9", minutes: 3 }],
    exams: new Map([
      ["mA", "2026-12-05"],
      ["mB", "2027-02-01"],
    ]),
    durations: { byOwner: new Map([["i-a1", { medianMs: 40_000, samples: 4 }]]), byKind: {} },
  }

  it("orders courses by exam proximity, then entries by overdue-ness", () => {
    const q = buildTodayQueue(input)
    expect(q.groups.map((g) => g.moduleId)).toEqual(["mA", "mB", null])
    const mA = q.groups[0]!
    expect(mA.daysToExam).toBe(7)
    expect(mA.topics.map((t) => t.topicId)).toEqual(["t2", "t1", null])
    expect(mA.topics[1]!.entries.map((e) => e.kind)).toEqual(["review", "new"])
  })

  it("estimates per entry and in total", () => {
    const q = buildTodayQueue(input)
    const a1 = q.groups[0]!.topics[1]!.entries[0]!
    expect(a1.seconds).toBe(40) // own history
    expect(q.totals).toMatchObject({ reviews: 4, new: 2, legacyCards: 1, entries: 7 })
    // 40 + 20 + 20 + 20 (reviews) + 20 (legacy) + 600 (unit) + 180 (planned minutes)
    expect(q.totals.seconds).toBe(900)
    expect(q.totals.minutes).toBe(15)
  })

  it("is deterministic regardless of input order", () => {
    const a = buildTodayQueue(input)
    const b = buildTodayQueue({ ...input, reviews: [...input.reviews].reverse() })
    expect(b).toEqual(a)
  })

  it("reports overdue days, negative for later today", () => {
    const q = buildTodayQueue(input)
    const legacy = q.groups[0]!.topics[2]!.entries[0]!
    expect(legacy.kind).toBe("legacy_card")
    if (legacy.kind === "legacy_card") expect(legacy.overdueDays).toBeLessThan(0)
  })
})
