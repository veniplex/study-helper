import { makeLocator } from "@/lib/model"
import type { GoldenCourse } from "./types"

/** Golden course 1: introductory economics (slides as pages), original text. */
export const economicsCourse: GoldenCourse = {
  id: "gold-econ",
  field: "economics",
  language: "en",
  materials: [
    {
      name: "Lecture 1 - Markets.pdf",
      chunks: [
        {
          locator: makeLocator("page", 1),
          headingPath: ["Markets", "Demand"],
          text: "A market brings buyers and sellers together. The demand curve shows how many units buyers want to purchase at each price. When the price of a good rises and nothing else changes, the quantity demanded falls. This inverse relationship is called the law of demand.",
        },
        {
          locator: makeLocator("page", 2),
          headingPath: ["Markets", "Supply"],
          text: "The supply curve shows how many units sellers offer at each price. When the price rises, sellers offer more, so the supply curve slopes upwards. Costs of production, technology and the number of sellers shift the whole curve.",
        },
        {
          locator: makeLocator("page", 3),
          headingPath: ["Markets", "Equilibrium"],
          text: "Market equilibrium is the price at which the quantity demanded equals the quantity supplied. At a price above equilibrium there is a surplus and sellers lower the price. At a price below equilibrium there is a shortage and the price rises. In the coffee market example the equilibrium price is 4 euros at 60 cups per hour.",
        },
      ],
    },
    {
      name: "Lecture 2 - Elasticity.pdf",
      chunks: [
        {
          locator: makeLocator("page", 1),
          headingPath: ["Elasticity", "Definition"],
          text: "Price elasticity of demand measures how strongly the quantity demanded reacts to a change in price. It is calculated as the percentage change in quantity demanded divided by the percentage change in price. Demand is called elastic if the absolute value is greater than 1 and inelastic if it is smaller than 1.",
        },
        {
          locator: makeLocator("page", 2),
          headingPath: ["Elasticity", "Worked example"],
          text: "Example: the price of a cinema ticket rises from 10 to 12 euros, which is 20 percent. The number of visitors falls from 500 to 400, which is 20 percent. The elasticity is therefore 1, which is called unit elastic. Total revenue stays almost the same.",
        },
        {
          locator: makeLocator("page", 3),
          headingPath: ["Elasticity", "Determinants"],
          text: "Demand is more elastic when close substitutes are available, when the good is a luxury and when buyers have a long time to adjust. Necessities such as basic medicine have inelastic demand because buyers cannot easily do without them.",
        },
        {
          locator: makeLocator("page", 4),
          headingPath: ["Elasticity", "Revenue"],
          text: "If demand is elastic, a price increase lowers total revenue. If demand is inelastic, a price increase raises total revenue. Firms therefore need to know the elasticity before they change prices.",
        },
      ],
    },
    {
      name: "Lecture 3 - Welfare.pdf",
      chunks: [
        {
          locator: makeLocator("page", 1),
          headingPath: ["Welfare", "Preview"],
          text: "Next week: consumer surplus, producer surplus and the welfare loss of taxes.",
        },
      ],
    },
  ],
  topics: [
    {
      key: "t1",
      title: "Demand, supply and equilibrium",
      summary: "How demand and supply curves work and where the market price settles.",
      parentKey: null,
      prerequisiteKeys: [],
      weight: 7,
      chunks: [1, 2, 3],
      thin: false,
      elements: [
        {
          type: "principle",
          title: "Law of demand",
          statement:
            "When the price of a good rises and nothing else changes, the quantity demanded falls.",
          difficulty: 1,
          sources: [1],
        },
        {
          type: "concept",
          title: "Supply curve",
          statement:
            "The supply curve shows how many units sellers offer at each price and slopes upwards, because sellers offer more when the price rises.",
          difficulty: 2,
          sources: [2],
        },
        {
          type: "concept",
          title: "Market equilibrium",
          statement:
            "Market equilibrium is the price at which the quantity demanded equals the quantity supplied.",
          prerequisiteTitles: ["Law of demand", "Supply curve"],
          difficulty: 2,
          sources: [3],
        },
        {
          type: "principle",
          title: "Adjustment towards equilibrium",
          statement:
            "At a price above equilibrium there is a surplus and sellers lower the price; at a price below equilibrium there is a shortage and the price rises.",
          prerequisiteTitles: ["Market equilibrium"],
          difficulty: 3,
          sources: [3],
        },
      ],
    },
    {
      key: "t2",
      title: "Price elasticity of demand",
      summary: "How strongly demand reacts to price changes, how to calculate it and what it means for revenue.",
      parentKey: null,
      prerequisiteKeys: ["t1"],
      weight: 9,
      chunks: [4, 5, 6, 7],
      thin: false,
      elements: [
        {
          type: "principle",
          title: "Price elasticity of demand",
          statement:
            "Price elasticity of demand is the percentage change in quantity demanded divided by the percentage change in price.",
          details: { formulaLatex: "E_d = \\frac{\\%\\Delta Q}{\\%\\Delta P}" },
          difficulty: 2,
          sources: [1],
        },
        {
          type: "fact",
          title: "Elastic and inelastic demand",
          statement:
            "Demand is called elastic if the absolute value of the elasticity is greater than 1 and inelastic if it is smaller than 1.",
          prerequisiteTitles: ["Price elasticity of demand"],
          difficulty: 1,
          sources: [1],
        },
        {
          type: "procedure",
          title: "Calculating elasticity from a price change",
          statement:
            "Elasticity is found by dividing the percentage change in quantity by the percentage change in price, for example 20 percent over 20 percent gives 1, which is unit elastic.",
          prerequisiteTitles: ["Price elasticity of demand"],
          difficulty: 3,
          sources: [2],
        },
        {
          type: "concept",
          title: "Determinants of elasticity",
          statement:
            "Demand is more elastic when close substitutes are available, when the good is a luxury and when buyers have a long time to adjust.",
          difficulty: 2,
          sources: [3],
        },
        {
          type: "principle",
          title: "Elasticity and total revenue",
          statement:
            "If demand is elastic, a price increase lowers total revenue; if demand is inelastic, a price increase raises total revenue.",
          prerequisiteTitles: ["Elastic and inelastic demand"],
          difficulty: 3,
          sources: [4],
        },
      ],
    },
    {
      key: "t3",
      title: "Consumer and producer surplus",
      summary: "Announced for the next lecture; only a preview line exists.",
      parentKey: null,
      prerequisiteKeys: ["t2"],
      weight: 2,
      chunks: [8],
      thin: true,
      elements: [],
    },
  ],
}
