import type { LufUnit } from "../types"

/** worked_example, computer science: tracing a recursive function. */
export const recursionUnit: LufUnit = {
  luf_version: "1.0",
  id: "u_cs_rec",
  course_id: "c_cs1",
  topic_id: "t_rec",
  knowledge_element_ids: ["ke_rec"],
  pattern: "worked_example",
  title: "Tracing a recursive call",
  goal: "Follow a recursive function down to its base case and back up.",
  estimated_minutes: 6,
  language: "en",
  steps: [
    {
      id: "s1",
      kind: "intro",
      title: "The function",
      blocks: [
        { id: "b1", type: "text", md: "A recursive function calls itself on a smaller problem. This one computes the factorial of n." },
        {
          id: "b2",
          type: "code",
          language: "python",
          code: "def fact(n):\n    if n <= 1:\n        return 1\n    return n * fact(n - 1)",
          highlight_lines: [2, 3],
        },
        { id: "b3", type: "callout", tone: "info", md: "The highlighted lines are the **base case**. Without it the calls would never stop." },
        { id: "b4", type: "formula", latex: "n! = n \\cdot (n-1)!" },
      ],
    },
    {
      id: "s2",
      kind: "practice",
      title: "Trace fact(3)",
      blocks: [
        {
          id: "b5",
          type: "stepper",
          prompt: "Trace fact(3) from the outside in, then back out.",
          steps: [
            { shown: "Calling fact(3): since 3 > 1 it returns 3 * fact(2)." },
            {
              md: "fact(2) returns 2 * fact(1).",
              input: {
                id: "i1",
                type: "numeric",
                prompt: "What does fact(1) return?",
                answer: 1,
                feedback: { correct: "Yes, the base case returns 1.", wrong: "Read the first branch of the function again." },
              },
            },
            {
              input: {
                id: "i2",
                type: "numeric",
                prompt: "What does fact(2) return?",
                answer: 2,
                feedback: { correct: "2 * 1 = 2.", wrong: "Multiply 2 by the value of fact(1).", hints: ["fact(1) is 1."] },
              },
            },
            {
              input: {
                id: "i3",
                type: "cloze",
                prompt: "Complete the result.",
                template: "fact(3) = 3 * {{g1}} = {{g2}}",
                gaps: { g1: { accept: ["2"] }, g2: { accept: ["6"] } },
              },
            },
          ],
          feedback: { correct: "The values come back up the call stack.", wrong: "Work from fact(1) upwards." },
          knowledge_element_id: "ke_rec",
          level: "apply",
        },
        {
          id: "b6",
          type: "order",
          prompt: "In which order do the calls finish, first to last?",
          items: [
            { id: "f3", text: "fact(3)" },
            { id: "f1", text: "fact(1)" },
            { id: "f2", text: "fact(2)" },
          ],
          correct_order: ["f1", "f2", "f3"],
          feedback: { correct: "The innermost call returns first.", wrong: "A call can only finish when the call it made has returned." },
          knowledge_element_id: "ke_rec",
          level: "understand",
        },
        {
          id: "b7",
          type: "reveal",
          label: "Show the call stack",
          blocks: [{ id: "b7a", type: "text", md: "fact(3) waits for fact(2), which waits for fact(1). Only fact(1) can return at once." }],
        },
      ],
    },
    {
      id: "s3",
      kind: "check",
      title: "Check yourself",
      blocks: [
        {
          id: "b8",
          type: "numeric",
          prompt: "What does fact(5) return?",
          answer: 120,
          feedback: { correct: "5 * 4 * 3 * 2 * 1 = 120.", wrong: "Multiply all whole numbers from 5 down to 1." },
          knowledge_element_id: "ke_rec",
          level: "apply",
        },
        {
          id: "b9",
          type: "cloze",
          prompt: "Complete the rule.",
          template: "The recursion stops when n is at most {{g1}}.",
          gaps: { g1: { accept: ["1", "one"] } },
          feedback: { correct: "That is the base case.", wrong: "Look at the condition in the if statement." },
          knowledge_element_id: "ke_rec",
          level: "remember",
        },
      ],
    },
  ],
  sources: [{ chunk_id: "ch_rec_1", material_id: "m_cs1", locator: "lecture 4, slides 3-9" }],
}
