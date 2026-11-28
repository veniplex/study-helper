import { describe, expect, it } from "vitest"
import {
  clampModelEffort,
  fallbackEffort,
  realismFactor,
  speedFactor,
  writableEstimates,
  type EffortTopic,
  type Pace,
} from "./effort-estimate"

const topic = (over: Partial<EffortTopic> = {}): EffortTopic => ({
  id: "t",
  byType: { fact: 10, concept: 5 },
  difficulty: { counts: [0, 0, 15, 0, 0], unrated: 0 },
  current: null,
  ...over,
})

describe("fallback effort formula", () => {
  it("sums minutes per element type and scales review minutes with the element count", () => {
    const e = fallbackEffort(topic())
    // 10 x 1.5 + 5 x 4 = 35; consolidate 15 x 3.5 x 30 / 60 = 26.25 -> 25; simulate 35 x 0.25 = 8.75 -> 10
    expect(e).toEqual({ learn: 35, consolidate: 25, simulate: 10 })
  })
  it("harder elements take longer, easier ones less", () => {
    const hard = fallbackEffort(topic({ difficulty: { counts: [0, 0, 0, 0, 15], unrated: 0 } }))
    const easy = fallbackEffort(topic({ difficulty: { counts: [15, 0, 0, 0, 0], unrated: 0 } }))
    expect(hard.learn).toBeGreaterThan(easy.learn)
  })
  it("keeps the volume-based estimate for a topic without elements, or zeros", () => {
    expect(fallbackEffort(topic({ byType: {}, current: { learn: 40, consolidate: 15, simulate: 10 } }))).toEqual({
      learn: 40,
      consolidate: 15,
      simulate: 10,
    })
    expect(fallbackEffort(topic({ byType: {} }))).toEqual({ learn: 0, consolidate: 0, simulate: 0 })
  })
  it("is at least 5 minutes per phase for a topic with elements", () => {
    const e = fallbackEffort(topic({ byType: { fact: 1 }, difficulty: { counts: [0, 0, 1, 0, 0], unrated: 0 } }))
    expect(e.learn).toBeGreaterThanOrEqual(5)
    expect(e.consolidate).toBeGreaterThanOrEqual(5)
    expect(e.simulate).toBeGreaterThanOrEqual(5)
  })
  it("uses the learner's pace only with enough samples", () => {
    const slow: Pace = { secondsPerReview: 60, reviewSamples: 50, doneRatio: null, doneDays: 0 }
    const few: Pace = { ...slow, reviewSamples: 5 }
    expect(speedFactor(slow)).toBe(1.8)
    expect(speedFactor(few)).toBe(1)
    expect(fallbackEffort(topic(), slow).learn).toBeGreaterThan(fallbackEffort(topic(), few).learn)
  })
  it("adds time for a learner who usually finishes part of a day's plan", () => {
    expect(realismFactor({ secondsPerReview: null, reviewSamples: 0, doneRatio: 0.8, doneDays: 8 })).toBeCloseTo(1 / 0.8)
    expect(realismFactor({ secondsPerReview: null, reviewSamples: 0, doneRatio: 0.5, doneDays: 8 })).toBe(1.4)
    expect(realismFactor({ secondsPerReview: null, reviewSamples: 0, doneRatio: 0.7, doneDays: 2 })).toBe(1)
    expect(realismFactor({ secondsPerReview: null, reviewSamples: 0, doneRatio: 1.2, doneDays: 9 })).toBe(1)
  })
})

describe("clamp on the model's numbers", () => {
  const formula = { learn: 40, consolidate: 20, simulate: 10 }
  it("accepts values inside the band", () => {
    const r = clampModelEffort({ learn: 55, consolidate: 12, simulate: 19 }, formula)
    expect(r.effort).toEqual({ learn: 55, consolidate: 12, simulate: 19 })
    expect(r.rejected).toEqual([])
  })
  it("replaces values outside the band by the formula value, per phase", () => {
    const r = clampModelEffort({ learn: 400, consolidate: 5, simulate: 10 }, formula)
    expect(r.effort).toEqual({ learn: 40, consolidate: 20, simulate: 10 })
    expect(r.rejected).toEqual(["learn", "consolidate"])
  })
  it("rejects NaN and negatives", () => {
    const r = clampModelEffort({ learn: Number.NaN, consolidate: -3, simulate: 10 }, formula)
    expect(r.rejected).toEqual(["learn", "consolidate"])
  })
})

describe("what F19 may write", () => {
  const cur = { learn: 30, consolidate: 10, simulate: 5 }
  it("skips topics the learner edited and unchanged values", () => {
    const topics = [
      { id: "a", edited: [], current: cur },
      { id: "b", edited: ["title", "effort"], current: cur },
      { id: "c", edited: [], current: { learn: 40, consolidate: 10, simulate: 10 } },
    ]
    const est = new Map([
      ["a", { learn: 45, consolidate: 15, simulate: 10 }],
      ["b", { learn: 45, consolidate: 15, simulate: 10 }],
      ["c", { learn: 40, consolidate: 10, simulate: 10 }],
    ])
    expect(writableEstimates(topics, est).map((w) => w.id)).toEqual(["a"])
  })
})
