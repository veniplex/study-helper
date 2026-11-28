import type { LufUnit } from "../types"

/** playground, physics: Boyle's law. Uses slider, value, plot, state_text and a numeric block with a unit. */
export const gasLawUnit: LufUnit = {
  luf_version: "1.0",
  id: "u_phy_boyle",
  course_id: "c_phy1",
  topic_id: "t_gas",
  knowledge_element_ids: ["ke_boyle"],
  pattern: "playground",
  title: "Squeezing a gas",
  goal: "See how pressure changes when the volume of a gas changes.",
  estimated_minutes: 5,
  language: "en",
  variables: [
    { name: "k", type: "number", initial: 240 },
    { name: "V", type: "number", initial: 10 },
    { name: "pressure", type: "number", expr: "k / V" },
  ],
  steps: [
    {
      id: "s1",
      kind: "explore",
      title: "Change the volume",
      blocks: [
        { id: "b1", type: "text", md: "A gas sits in a cylinder at constant temperature. Move the piston and watch the pressure." },
        { id: "b2", type: "slider", label: "Volume", bind: "V", min: 2, max: 20, step: 2, format: "{value} L" },
        { id: "b3", type: "value", label: "Pressure", expr: "pressure", format: "{value} kPa" },
        {
          id: "b4",
          type: "plot",
          x: { var: "V", min: 2, max: 20 },
          series: [{ expr: "k / V", label: "Pressure in kPa" }],
          marker_expr: "pressure",
        },
        {
          id: "b5",
          type: "state_text",
          cases: [
            { when: "pressure > 60", md: "The gas is squeezed into a small space, so the pressure is high." },
            { when: "pressure <= 60", md: "The gas has room to spread out, so the pressure is low." },
          ],
        },
      ],
    },
    {
      id: "s2",
      kind: "practice",
      title: "Find the rule",
      blocks: [
        { id: "b6", type: "callout", tone: "info", md: "Halve the volume and the pressure doubles. The product stays the same." },
        { id: "b7", type: "formula", latex: "p \\cdot V = k" },
        {
          id: "b8",
          type: "numeric",
          prompt: "The volume is 5 L. What is the pressure in kPa?",
          answer: 48,
          tolerance: 0.5,
          unit: "kPa",
          feedback: { correct: "240 / 5 = 48.", wrong: "Divide k = 240 by the volume.", hints: ["p = k / V"] },
          knowledge_element_id: "ke_boyle",
          level: "apply",
        },
      ],
    },
    {
      id: "s3",
      kind: "check",
      title: "Check yourself",
      blocks: [
        {
          id: "b9",
          type: "numeric",
          prompt: "What is the pressure when the volume is 4 L?",
          answer_expr: "k / 4",
          tolerance: 0.5,
          unit: "kPa",
          accept_units: ["kpa", "kPa"],
          feedback: { correct: "Smaller volume, higher pressure.", wrong: "Use p = k / V with V = 4." },
          knowledge_element_id: "ke_boyle",
          level: "apply",
        },
        {
          id: "b10",
          type: "choice",
          prompt: "The volume is tripled at constant temperature. What happens to the pressure?",
          options: [
            { id: "a", text: "It is three times as high" },
            { id: "b", text: "It is one third" },
            { id: "c", text: "It stays the same" },
          ],
          correct: ["b"],
          feedback: { correct: "Pressure and volume are inversely proportional.", wrong: "Their product is constant." },
          knowledge_element_id: "ke_boyle",
          level: "understand",
        },
      ],
    },
  ],
  sources: [{ chunk_id: "ch_phy_8", material_id: "m_phy1", locator: "lecture 6, slides 5-12" }],
}
