import type { LufUnit } from "../types"

/** The complete example unit of spec section 5.1, verbatim. Pattern: playground (economics). */
export const elasticityUnit: LufUnit = {
  luf_version: "1.0",
  id: "u_01",
  course_id: "c_01",
  topic_id: "t_02",
  knowledge_element_ids: ["ke_01"],
  pattern: "playground",
  title: "Elasticity playground",
  goal: "Predict how revenue reacts to a price change.",
  estimated_minutes: 6,
  language: "en",
  variables: [
    { name: "price", type: "number", initial: 3 },
    { name: "qty", type: "number", expr: "110 - 10 * price" },
    { name: "revenue", type: "number", expr: "price * qty" },
  ],
  steps: [
    {
      id: "s1",
      kind: "explore",
      title: "Move the price",
      blocks: [
        { id: "b1", type: "text", md: "A café sells coffee. Move the price and watch demand and revenue." },
        { id: "b2", type: "slider", label: "Price per cup", bind: "price", min: 1, max: 10, step: 1, format: "€{value}" },
        { id: "b3", type: "meter", label: "Cups sold", expr: "qty", max: 100 },
        { id: "b4", type: "meter", label: "Revenue", expr: "revenue", max: 300, format: "€{value}" },
      ],
    },
    {
      id: "s2",
      kind: "check",
      title: "Check yourself",
      blocks: [
        {
          id: "b5",
          type: "choice",
          prompt: "At which price does the café earn the most?",
          options: [
            { id: "a", text: "€3" },
            { id: "b", text: "€5" },
            { id: "c", text: "€8" },
          ],
          correct: ["b"],
          feedback: {
            correct: "Right. Revenue peaks where demand turns from inelastic to elastic.",
            wrong: "Move the slider to this price and compare the revenue bar.",
          },
          scored: true,
          knowledge_element_id: "ke_01",
          level: "apply",
        },
      ],
    },
  ],
  sources: [{ chunk_id: "ch_118", material_id: "m_01", locator: "slides 10–14" }],
}
