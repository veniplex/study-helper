import type { GoldenCase } from "./types"

/** Law: exact terminology required (high strictness). */
export const lawCase: GoldenCase = {
  field: "Law",
  id: "law-contract-formation",
  blockType: "short_answer",
  prompt: "How is a contract concluded, and until when can the acceptance be given?",
  profile: { terminologyStrictness: "high", answerConventions: "Use the technical terms of the course." },
  rubric: [
    { id: "r1", text: "Names both declarations of intent that form a contract: offer and acceptance", points: 2 },
    { id: "r2", text: "States that the acceptance must reach the offeror within the period set in the offer", points: 2 },
    { id: "r3", text: "States that a late acceptance counts as a new offer", points: 1 },
  ],
  chunks: [
    {
      id: "gc-law-1",
      materialId: "m-law",
      locator: { kind: "page", start: 12, label: "p. 12" },
      text: "A contract comes into being through two matching declarations of intent: an offer and its acceptance. The acceptance must reach the offeror within the period set in the offer. A late acceptance is treated as a new offer.",
    },
  ],
  answers: [
    {
      id: "law-full",
      label: "complete with the technical terms",
      answer:
        "A contract is concluded by offer and acceptance, two matching declarations of intent. The acceptance must reach the offeror within the period set in the offer. A late acceptance counts as a new offer.",
      expected: { r1: { status: "met", points: 2 }, r2: { status: "met", points: 2 }, r3: { status: "met", points: 1 } },
      quotes: {
        r1: "offer and acceptance, two matching declarations of intent",
        r2: "The acceptance must reach the offeror within the period set in the offer",
        r3: "A late acceptance counts as a new offer",
      },
    },
    {
      id: "law-loose-terms",
      label: "right idea, imprecise terms (strictness high)",
      answer: "A contract needs an offer and some kind of agreement by the other side. The agreement has to come in time.",
      expected: { r1: { status: "partly", points: 1 }, r2: { status: "partly", points: 1 }, r3: { status: "missing", points: 0 } },
      quotes: {
        r1: "A contract needs an offer and some kind of agreement by the other side",
        r2: "The agreement has to come in time",
      },
    },
    {
      id: "law-contradiction",
      label: "contradicts the material",
      answer: "The acceptance can arrive whenever the other side likes, a deadline in the offer does not matter.",
      expected: { r1: { status: "missing", points: 0 }, r2: { status: "missing", points: 0 }, r3: { status: "missing", points: 0 } },
      quotes: {},
    },
  ],
}
