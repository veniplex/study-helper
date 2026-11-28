import { describe, expect, it } from "vitest"
import { MAX_QUEUE_CARDS, cardMinutes, estimateQueueMinutes } from "./queue-minutes"

describe("estimateQueueMinutes", () => {
  it("is zero for an empty queue", () => {
    expect(estimateQueueMinutes({ dueCards: 0, plannedMinutes: 0 })).toBe(0)
  })

  it("counts 20 seconds per card, rounded up", () => {
    expect(cardMinutes(3)).toBe(1)
    expect(cardMinutes(9)).toBe(3)
    expect(cardMinutes(10)).toBe(4)
  })

  it("caps cards at one session of 100", () => {
    expect(cardMinutes(5000)).toBe(cardMinutes(MAX_QUEUE_CARDS))
    expect(cardMinutes(MAX_QUEUE_CARDS)).toBe(34)
  })

  it("adds the planned sessions", () => {
    expect(estimateQueueMinutes({ dueCards: 9, plannedMinutes: 45 })).toBe(48)
    expect(estimateQueueMinutes({ dueCards: 0, plannedMinutes: 90 })).toBe(90)
  })

  it("ignores negative input", () => {
    expect(estimateQueueMinutes({ dueCards: -4, plannedMinutes: -10 })).toBe(0)
  })
})
