import type { GoldenCase } from "./types"

const loc = (label: string) => ({ kind: "slide" as const, start: 1, label })

/** Economics: paraphrase is fine (medium strictness), one criterion about a consequence. */
export const economicsCase: GoldenCase = {
  field: "Economics",
  id: "eco-elasticity",
  blockType: "long_answer",
  prompt: "Explain price elasticity of demand: what it is, when demand is called elastic and what that means for revenue.",
  profile: { terminologyStrictness: "medium", answerConventions: "State the formula in words." },
  rubric: [
    { id: "r1", text: "Defines price elasticity as the percentage change in quantity demanded divided by the percentage change in price", points: 2 },
    { id: "r2", text: "States that demand is elastic when the absolute value is above 1", points: 2 },
    { id: "r3", text: "Says that with elastic demand a price increase lowers total revenue", points: 1 },
  ],
  chunks: [
    {
      id: "gc-eco-1",
      materialId: "m-eco",
      locator: loc("slide 3"),
      text: "Price elasticity of demand is the percentage change in quantity demanded divided by the percentage change in price. Demand is called elastic if the result is above 1 in absolute value, inelastic if it is below 1.",
    },
    {
      id: "gc-eco-2",
      materialId: "m-eco",
      locator: loc("slide 4"),
      text: "With elastic demand a price increase lowers total revenue, because quantity falls by a larger percentage than price rises. With inelastic demand a price increase raises revenue.",
    },
  ],
  answers: [
    {
      id: "eco-full",
      label: "complete and correct",
      answer:
        "Price elasticity of demand is the percentage change in quantity demanded divided by the percentage change in price. Demand is elastic when its absolute value is above 1. Then a price increase lowers total revenue.",
      expected: { r1: { status: "met", points: 2 }, r2: { status: "met", points: 2 }, r3: { status: "met", points: 1 } },
      quotes: {
        r1: "percentage change in quantity demanded divided by the percentage change in price",
        r2: "Demand is elastic when its absolute value is above 1",
        r3: "a price increase lowers total revenue",
      },
    },
    {
      id: "eco-partial",
      label: "vague definition, correct threshold, no revenue effect",
      answer: "Elasticity measures how much the quantity reacts when the price changes. If it is above one, demand is elastic.",
      expected: { r1: { status: "partly", points: 1 }, r2: { status: "met", points: 2 }, r3: { status: "missing", points: 0 } },
      quotes: {
        r1: "Elasticity measures how much the quantity reacts when the price changes",
        r2: "If it is above one, demand is elastic",
      },
    },
    {
      id: "eco-wrong",
      label: "definition inverted and threshold reversed",
      answer: "Elasticity is the change in price divided by the change in quantity. Demand is elastic when the value is below 1.",
      expected: { r1: { status: "missing", points: 0 }, r2: { status: "missing", points: 0 }, r3: { status: "missing", points: 0 } },
      quotes: {},
    },
    {
      id: "eco-empty-ish",
      label: "no content",
      answer: "I am not sure what to write here.",
      expected: { r1: { status: "missing", points: 0 }, r2: { status: "missing", points: 0 }, r3: { status: "missing", points: 0 } },
      quotes: {},
    },
  ],
}
