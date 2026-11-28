import { makeLocator } from "@/lib/model"
import type { GoldenCourse } from "./types"

/** Golden course 2: introductory contract law (script as pages), original text. */
export const lawCourse: GoldenCourse = {
  id: "gold-law",
  field: "law",
  language: "en",
  materials: [
    {
      name: "Script Part 1 - Formation.pdf",
      chunks: [
        {
          locator: makeLocator("page", 1),
          headingPath: ["Contracts", "Overview"],
          text: "A contract is an agreement between two or more parties that creates legal obligations. A contract comes into being through two matching declarations of intent: an offer and its acceptance.",
        },
        {
          locator: makeLocator("page", 2),
          headingPath: ["Contracts", "Offer"],
          text: "An offer is a declaration that is sufficiently definite and shows the will to be bound once the other party accepts. An invitation to make offers, such as a shop window display or a catalogue, is not an offer. The offeror is bound to the offer for the period stated in it, or otherwise for a reasonable time.",
        },
        {
          locator: makeLocator("page", 3),
          headingPath: ["Contracts", "Acceptance"],
          text: "Acceptance is the unconditional agreement to the terms of the offer. A reply that adds conditions or changes the terms is a new offer, not an acceptance. Silence generally does not count as acceptance. The acceptance must reach the offeror within the time limit of the offer.",
        },
        {
          locator: makeLocator("page", 4),
          headingPath: ["Contracts", "Form"],
          text: "As a rule no particular form is required for a contract. Written form is demanded only by special rules, for example for the sale of land. A contract that does not comply with a required form is void.",
        },
      ],
    },
    {
      name: "Script Part 2 - Defects.pdf",
      chunks: [
        {
          locator: makeLocator("page", 1),
          headingPath: ["Defects", "Mistake"],
          text: "A party that was mistaken about the content of its declaration may avoid the contract. Avoidance must be declared without undue delay after the mistake was discovered. The party that avoids the contract must compensate the other party for the damage it suffered by relying on the contract.",
        },
        {
          locator: makeLocator("page", 2),
          headingPath: ["Defects", "Case"],
          text: "Case: a shop owner mistakenly labels a lamp with the price 9 euros instead of 90 euros. A customer accepts at the checkout. The owner may avoid the contract for mistake but must reimburse the reliance damage of the customer, for example travel costs.",
        },
      ],
    },
  ],
  topics: [
    {
      key: "t1",
      title: "Formation of a contract",
      summary: "Offer, acceptance and form: how a contract comes into being.",
      parentKey: null,
      prerequisiteKeys: [],
      weight: 9,
      chunks: [1, 2, 3, 4],
      thin: false,
      elements: [
        {
          type: "procedure",
          title: "Formation of a contract",
          statement:
            "A contract comes into being through two matching declarations of intent: an offer and its acceptance.",
          details: { steps: ["offer", "acceptance"] },
          difficulty: 2,
          sources: [1],
        },
        {
          type: "concept",
          title: "Offer",
          statement:
            "An offer is a declaration that is sufficiently definite and shows the will to be bound once the other party accepts; an invitation to make offers, such as a shop window display, is not an offer.",
          difficulty: 3,
          sources: [2],
        },
        {
          type: "fact",
          title: "Binding period of an offer",
          statement:
            "The offeror is bound to the offer for the period stated in it, or otherwise for a reasonable time.",
          prerequisiteTitles: ["Offer"],
          difficulty: 2,
          sources: [2],
        },
        {
          type: "principle",
          title: "Acceptance",
          statement:
            "Acceptance is the unconditional agreement to the terms of the offer; a reply that adds conditions or changes the terms is a new offer, not an acceptance.",
          prerequisiteTitles: ["Offer"],
          difficulty: 3,
          sources: [3],
        },
        {
          type: "fact",
          title: "Form of a contract",
          statement:
            "As a rule no particular form is required for a contract; a contract that does not comply with a required form is void.",
          difficulty: 2,
          sources: [4],
        },
      ],
    },
    {
      key: "t2",
      title: "Mistake and avoidance",
      summary: "When a mistaken declaration can be avoided and what the avoiding party owes.",
      parentKey: null,
      prerequisiteKeys: ["t1"],
      weight: 6,
      chunks: [5, 6],
      thin: false,
      elements: [
        {
          type: "principle",
          title: "Avoidance for mistake",
          statement:
            "A party that was mistaken about the content of its declaration may avoid the contract, and must declare the avoidance without undue delay after the mistake was discovered.",
          difficulty: 3,
          sources: [1],
        },
        {
          type: "fact",
          title: "Reliance damage",
          statement:
            "The party that avoids the contract must compensate the other party for the damage it suffered by relying on the contract.",
          prerequisiteTitles: ["Avoidance for mistake"],
          difficulty: 3,
          sources: [1],
        },
        {
          type: "case",
          title: "Mislabelled price at the checkout",
          statement:
            "A shop owner who mislabels a lamp with 9 euros instead of 90 euros may avoid the contract for mistake but must reimburse the reliance damage of the customer, for example travel costs.",
          prerequisiteTitles: ["Avoidance for mistake"],
          difficulty: 4,
          sources: [2],
        },
      ],
    },
  ],
}
