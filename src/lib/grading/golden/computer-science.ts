import type { GoldenCase } from "./types"

/** Computer science: a code answer, read and traced as text (low strictness). */
export const computerScienceCase: GoldenCase = {
  field: "Computer science",
  id: "cs-recursive-sum",
  blockType: "code_answer",
  code: { language: "python" },
  prompt: "Write a recursive function sum_to(n) that returns 1 + 2 + ... + n for n >= 0.",
  profile: { terminologyStrictness: "low" },
  rubric: [
    { id: "r1", text: "Has a base case that stops the recursion", points: 1 },
    { id: "r2", text: "The recursive call works on a smaller problem (n - 1)", points: 2 },
    { id: "r3", text: "Combines the recursive result with n so the function returns the sum", points: 1 },
  ],
  chunks: [
    {
      id: "gc-cs-1",
      materialId: "m-cs",
      locator: { kind: "slide", start: 7, label: "slide 7" },
      text: "A recursive function needs a base case that stops the recursion and a recursive case that reduces the problem. Example: def fact(n): return 1 if n == 0 else n * fact(n - 1).",
    },
  ],
  answers: [
    {
      id: "cs-correct",
      label: "correct",
      answer: "def sum_to(n):\n    if n == 0:\n        return 0\n    return n + sum_to(n - 1)",
      expected: { r1: { status: "met", points: 1 }, r2: { status: "met", points: 2 }, r3: { status: "met", points: 1 } },
      quotes: { r1: "if n == 0:\n        return 0", r2: "sum_to(n - 1)", r3: "return n + sum_to(n - 1)" },
    },
    {
      id: "cs-no-base",
      label: "missing base case",
      answer: "def sum_to(n):\n    return n + sum_to(n - 1)",
      expected: { r1: { status: "missing", points: 0 }, r2: { status: "met", points: 2 }, r3: { status: "met", points: 1 } },
      quotes: { r2: "sum_to(n - 1)", r3: "return n + sum_to(n - 1)" },
    },
    {
      id: "cs-no-reduce",
      label: "recursion that does not reduce the problem",
      answer: "def sum_to(n):\n    if n == 0:\n        return 0\n    return n + sum_to(n)",
      expected: { r1: { status: "met", points: 1 }, r2: { status: "missing", points: 0 }, r3: { status: "partly", points: 0.5 } },
      quotes: { r1: "if n == 0:\n        return 0", r3: "return n + sum_to(n)" },
    },
  ],
}
