import type { LufUnit } from "../types"

const claim = "We multiply the derivatives of both factors."
const text = `To differentiate x² sin x we write 2x · cos x. ${claim} This is the product rule.`
const start = text.indexOf(claim)

/** error_hunt, mathematics: find the faulty step in a differentiation. */
export const productRuleUnit: LufUnit = {
  luf_version: "1.0",
  id: "u_math_prod",
  course_id: "c_math1",
  topic_id: "t_deriv",
  knowledge_element_ids: ["ke_prod"],
  pattern: "error_hunt",
  title: "Spot the wrong step",
  goal: "Find the mistake in a product rule calculation and correct it.",
  estimated_minutes: 5,
  language: "en",
  steps: [
    {
      id: "s1",
      kind: "intro",
      title: "The rule",
      blocks: [
        { id: "b1", type: "text", md: "The product rule tells you how to differentiate a product of two functions." },
        { id: "b2", type: "formula", latex: "(u \\cdot v)' = u' \\cdot v + u \\cdot v'" },
      ],
    },
    {
      id: "s2",
      kind: "practice",
      title: "Find the error",
      blocks: [
        {
          id: "b3",
          type: "highlight",
          prompt: "Mark the sentence that is wrong.",
          text,
          targets: [{ start, end: start + claim.length }],
          max_selections: 2,
          feedback: { correct: "That sentence misstates the rule.", wrong: "Look for the sentence that describes what the product rule does." },
          knowledge_element_id: "ke_prod",
          level: "evaluate",
        },
        {
          id: "b4",
          type: "short_answer",
          prompt: "State the product rule in your own words.",
          rubric: [
            { id: "r1", text: "States that the derivative is u'v + uv'", points: 2 },
            { id: "r2", text: "Says that each factor is differentiated while the other stays", points: 1 },
          ],
          max_chars: 300,
          knowledge_element_id: "ke_prod",
          level: "understand",
        },
      ],
    },
    {
      id: "s3",
      kind: "check",
      title: "Check yourself",
      blocks: [
        {
          id: "b5",
          type: "numeric",
          prompt: "Evaluate the correct derivative of x² sin x at x = 1. Round to two decimals.",
          answer_expr: "2 * sin(1) + cos(1)",
          tolerance: 0.01,
          feedback: { correct: "2x sin x + x² cos x at x = 1.", wrong: "Use u'v + uv' with u = x² and v = sin x." },
          knowledge_element_id: "ke_prod",
          level: "apply",
        },
      ],
    },
  ],
  sources: [{ chunk_id: "ch_math_44", material_id: "m_math1", locator: "section 3.2" }],
}
