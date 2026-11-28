import { describe, expect, it } from "vitest"
import { retrievabilityAt } from "@/lib/learning/fsrs"
import {
  courseReadiness,
  elementReadiness,
  summarizeReadiness,
  topicReadiness,
  topicStatus,
  type ReadinessElement,
  type ReadinessMemory,
} from "./readiness"

const at = new Date("2026-11-28T12:00:00Z")
const DAY = 86_400_000

const mem = (stability: number, daysAgo: number, extra: Partial<ReadinessMemory> = {}): ReadinessMemory => ({
  state: 2,
  stability,
  reps: 3,
  lastReview: new Date(at.getTime() - daysAgo * DAY),
  introducedAt: null,
  ...extra,
})

let n = 0
const el = (memory: ReadinessMemory | null, extra: Partial<ReadinessElement> = {}): ReadinessElement => ({
  id: `e${++n}`,
  topicId: "t1",
  moduleId: "m1",
  origin: "generated",
  status: "ready",
  difficulty: null,
  memory,
  disputed: false,
  ...extra,
})

describe("element readiness", () => {
  it("is the FSRS retrievability at the target time", () => {
    const m = mem(10, 10)
    expect(elementReadiness(m, at)).toBeCloseTo(0.9, 2) // stability = days to 90 %
    expect(elementReadiness(m, at)).toBe(retrievabilityAt(m, at))
    // ready by the exam in 20 days: lower
    expect(elementReadiness(m, new Date(at.getTime() + 20 * DAY))).toBeLessThan(0.85)
  })
  it("is 0 when not introduced, and when introduced but never retrieved", () => {
    expect(elementReadiness(null, at)).toBe(0)
    expect(elementReadiness({ state: 0, stability: 0, reps: 0, lastReview: null, introducedAt: at }, at)).toBe(0)
  })
})

describe("topic status thresholds", () => {
  const base = { counted: 4, introduced: 4, notIntroduced: 0, thin: false }
  it.each([
    [null, "new"],
    [0.0, "weak"],
    [0.49, "weak"],
    [0.5, "shaky"],
    [0.79, "shaky"],
    [0.8, "solid"],
    [1, "solid"],
  ] as const)("%s → %s", (readiness, status) => {
    expect(topicStatus({ ...base, readiness })).toBe(status)
  })
  it("is new while nothing is introduced, shaky when solid would overclaim", () => {
    expect(topicStatus({ ...base, readiness: 0, introduced: 0, notIntroduced: 4 })).toBe("new")
    expect(topicStatus({ ...base, readiness: 0.9, introduced: 3, notIntroduced: 1 })).toBe("shaky")
    expect(topicStatus({ ...base, readiness: 0.95, thin: true })).toBe("shaky")
    expect(topicStatus({ ...base, readiness: 0.95, counted: 1, introduced: 1 })).toBe("shaky")
  })
})

describe("summarizeReadiness", () => {
  it("counts not-introduced elements as 0", () => {
    const s = summarizeReadiness([el(mem(1e6, 0)), el(null)], at)
    expect(s.readiness).toBeCloseTo(0.5, 3)
    expect(s).toMatchObject({ counted: 2, introduced: 1, notIntroduced: 1, status: "shaky" })
  })
  it("excludes disputed and non-ready elements, and reports them", () => {
    const s = summarizeReadiness(
      [el(mem(1e6, 0)), el(null, { disputed: true }), el(null, { status: "flagged" }), el(null, { status: "draft" })],
      at
    )
    expect(s.readiness).toBeCloseTo(1, 3)
    expect(s.excluded).toEqual({ disputed: 1, notReady: 2 })
    expect(s.counted).toBe(1)
  })
  it("weights by difficulty only when asked (unrated = 3)", () => {
    const easyKnown = el(mem(1e6, 0), { difficulty: 1 })
    const hardUnknown = el(null, { difficulty: 5 })
    expect(summarizeReadiness([easyKnown, hardUnknown], at).readiness).toBeCloseTo(0.5, 3)
    expect(summarizeReadiness([easyKnown, hardUnknown], at, { weightByDifficulty: true }).readiness).toBeCloseTo(1 / 6, 3)
    expect(summarizeReadiness([el(mem(1e6, 0)), el(null)], at, { weightByDifficulty: true }).readiness).toBeCloseTo(0.5, 3)
  })
  it("an empty topic is new with null readiness", () => {
    expect(summarizeReadiness([], at)).toMatchObject({ readiness: null, status: "new", counted: 0 })
  })
})

describe("topic and course readiness", () => {
  const legacy = el(mem(1e6, 0), { topicId: null, origin: "legacy" })
  const inTopic = [el(mem(1e6, 0)), el(mem(1e6, 0))]
  it("legacy elements count for the course, never for a topic", () => {
    const t = topicReadiness({ id: "t1", status: "ok" }, [...inTopic, legacy], at)
    expect(t.counted).toBe(2)
    expect(t.legacy).toBe(0)
    const c = courseReadiness([...inTopic, legacy, el(null)], at)
    expect(c.source).toBe("memory")
    if (c.source === "memory") {
      expect(c.summary.counted).toBe(4)
      expect(c.summary.legacy).toBe(1)
      expect(c.summary.readiness).toBeCloseTo(0.75, 3)
    }
  })
  it("a thin topic is never solid", () => {
    expect(topicReadiness({ id: "t1", status: "thin" }, inTopic, at)).toMatchObject({ thin: true, status: "shaky" })
    expect(topicReadiness({ id: "t1", status: "ok" }, inTopic, at).status).toBe("solid")
  })
  it("falls back to the labelled 1.x capacity traffic light without elements", () => {
    expect(courseReadiness([], at, { remainingMinutes: 100, capacityMinutes: 1000 })).toEqual({
      source: "capacity_fallback",
      trafficLight: "on_track",
      remainingMinutes: 100,
      capacityMinutes: 1000,
    })
    expect(courseReadiness([], at, { remainingMinutes: 1100, capacityMinutes: 1000 })).toMatchObject({ trafficLight: "unreachable" })
    expect(courseReadiness([], at, null)).toEqual({ source: "none" })
  })
})
