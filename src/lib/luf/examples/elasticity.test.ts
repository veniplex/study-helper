import { describe, expect, it } from "vitest"
import { blockSchema } from "../schema"
import { scoreBlock } from "../scoring"
import { resolveVariables } from "../variables"
import { validateUnit } from "../validate"
import { elasticityUnit } from "./elasticity"
import type { ClosedBlock } from "../types"

/** Acceptance, phase 4: the 5.1 example "renders and scores correctly from JSON alone". */
describe("spec 5.1 example", () => {
  const unit = JSON.parse(JSON.stringify(elasticityUnit))

  it("validates with zero issues", () => {
    expect(validateUnit(unit).issues).toEqual([])
  })

  it("evaluates its variables: price 3 gives qty 80 and revenue 240", () => {
    const r = resolveVariables(elasticityUnit.variables)
    expect(r.errors).toEqual({})
    expect(r.values).toEqual({ price: 3, qty: 80, revenue: 240 })
  })

  const revenueAt = (price: number) => resolveVariables(elasticityUnit.variables, { price }).values.revenue as number

  it("has its revenue maximum over the slider range at 5 (tied with 6) and the key b (€5) is consistent", () => {
    const slider = elasticityUnit.steps[0]!.blocks[1]!
    if (slider.type !== "slider") throw new Error("fixture changed")
    const prices: number[] = []
    for (let p = slider.min; p <= slider.max; p += slider.step) prices.push(p)
    const revenues = prices.map(revenueAt)
    const best = Math.max(...revenues)
    expect(best).toBe(300)
    expect(prices.filter((_, i) => revenues[i] === best)).toEqual([5, 6])
    // the offered options and their revenue: €3 -> 240, €5 -> 300, €8 -> 240
    expect([3, 5, 8].map(revenueAt)).toEqual([240, 300, 240])
    // the key names the option with the highest revenue
    const choice = elasticityUnit.steps[1]!.blocks[0]!
    if (choice.type !== "choice") throw new Error("fixture changed")
    const priceOf = (optionId: string) => Number(choice.options.find((o) => o.id === optionId)?.text.replace("€", ""))
    const keyed = choice.correct.map(priceOf)
    expect(keyed).toEqual([5])
    expect(revenueAt(keyed[0] as number)).toBe(best)
    // the revenue meter max (300) is reached exactly, never exceeded, on the integer slider
    expect(Math.max(...revenues)).toBeLessThanOrEqual(300)
    // the continuous optimum 5.5 would give 302.5 and exceed the meter, but the slider step is 1
    expect(5.5 * (110 - 10 * 5.5)).toBe(302.5)
  })

  it("scores the choice block from JSON alone", () => {
    const choice = blockSchema.parse(JSON.parse(JSON.stringify(elasticityUnit.steps[1]!.blocks[0]))) as ClosedBlock
    expect(scoreBlock(choice, ["b"])).toMatchObject({ score: 1, maxScore: 1, correct: true })
    expect(scoreBlock(choice, ["a"])).toMatchObject({ score: 0, correct: false })
    expect(scoreBlock(choice, ["c"])).toMatchObject({ score: 0, correct: false })
  })
})
