import type { LufUnit } from "../types"

/** produce_and_review, computer science: write a small function against a rubric. */
export const codeReviewUnit: LufUnit = {
  luf_version: "1.0",
  id: "u_cs_prod",
  course_id: "c_cs1",
  topic_id: "t_funcs",
  knowledge_element_ids: ["ke_func"],
  pattern: "produce_and_review",
  title: "Write a small function",
  goal: "Write a function that returns the larger of two numbers and review your own solution.",
  estimated_minutes: 7,
  language: "en",
  steps: [
    {
      id: "s1",
      kind: "intro",
      title: "The task",
      blocks: [
        { id: "b1", type: "text", md: "A good function has a clear name, takes its input as parameters and returns a result instead of printing it." },
        { id: "b2", type: "code", language: "python", code: "def add(a, b):\n    return a + b" },
      ],
    },
    {
      id: "s2",
      kind: "practice",
      title: "Write it",
      blocks: [
        {
          id: "b3",
          type: "code_answer",
          prompt: "Write a function larger(a, b) that returns the larger of two numbers.",
          language: "python",
          starter: "def larger(a, b):\n    ",
          rubric: [
            { id: "r1", text: "Defines larger with two parameters", points: 1 },
            { id: "r2", text: "Returns a value instead of printing it", points: 1 },
            { id: "r3", text: "Handles a > b, a < b and a == b correctly", points: 2 },
          ],
          tests: [
            { input: "larger(2, 5)", expected: "5" },
            { input: "larger(7, 3)", expected: "7" },
            { input: "larger(4, 4)", expected: "4" },
          ],
          knowledge_element_id: "ke_func",
          level: "create",
        },
      ],
    },
    {
      id: "s3",
      kind: "reflect",
      title: "Review",
      blocks: [
        {
          id: "b4",
          type: "self_explain",
          prompt: "Why does your function work when both numbers are equal?",
          rubric: [{ id: "r1", text: "Explains that either argument can be returned when they are equal", points: 1 }],
        },
      ],
    },
    {
      id: "s4",
      kind: "check",
      title: "Check yourself",
      blocks: [
        {
          id: "b5",
          type: "choice",
          prompt: "Which line makes larger(2, 5) return a value?",
          options: [
            { id: "a", text: "print(b)" },
            { id: "b", text: "return b" },
            { id: "c", text: "b" },
          ],
          correct: ["b"],
          feedback: { correct: "return hands the value back to the caller.", wrong: "print shows a value but does not return it." },
          knowledge_element_id: "ke_func",
          level: "understand",
        },
      ],
    },
  ],
  sources: [{ chunk_id: "ch_cs_20", material_id: "m_cs1", locator: "lecture 2, slides 14-18" }],
}
