import { makeLocator } from "@/lib/model"
import type { GoldenCourse } from "./types"

/** Golden course 3: introductory algorithms (Markdown notes, line locators), original text. */
export const computerScienceCourse: GoldenCourse = {
  id: "gold-cs",
  field: "computer science",
  language: "en",
  materials: [
    {
      name: "Week 1 - Recursion.md",
      chunks: [
        {
          locator: makeLocator("line", 1, 18),
          headingPath: ["Recursion", "Idea"],
          text: "A recursive function is a function that calls itself to solve a smaller instance of the same problem. Every recursive function needs a base case that returns without a further call and a recursive case that moves towards the base case. Without a base case the function calls itself until the call stack overflows.",
        },
        {
          locator: makeLocator("line", 20, 38),
          headingPath: ["Recursion", "Example"],
          text: "Example: the factorial of n is defined as n times the factorial of n minus 1, with the base case that the factorial of 0 is 1. The call factorial(3) evaluates 3 times factorial(2), which evaluates 2 times factorial(1), which evaluates 1 times factorial(0). The result is 6.",
        },
        {
          locator: makeLocator("line", 40, 52),
          headingPath: ["Recursion", "Versus iteration"],
          text: "Every recursion can be rewritten as a loop, often with an explicit stack. A loop avoids the cost of many stack frames, while a recursive solution is often shorter and closer to the mathematical definition.",
        },
      ],
    },
    {
      name: "Week 2 - Sorting.md",
      chunks: [
        {
          locator: makeLocator("line", 1, 22),
          headingPath: ["Sorting", "Merge sort"],
          text: "Merge sort splits the list into two halves, sorts each half recursively and merges the two sorted halves. Its running time is n log n in the best, average and worst case. It needs additional memory proportional to n.",
        },
        {
          locator: makeLocator("line", 25, 48),
          headingPath: ["Sorting", "Quicksort"],
          text: "Quicksort chooses a pivot element, partitions the list into elements smaller and larger than the pivot and sorts both parts recursively. Its average running time is n log n, but the worst case is n squared, for example when the pivot is always the smallest element. It sorts in place.",
        },
        {
          locator: makeLocator("line", 50, 66),
          headingPath: ["Sorting", "Merging"],
          text: "To merge two sorted lists, compare the first elements of both lists, move the smaller one to the result and repeat until one list is empty. Then append the rest of the other list. This takes time proportional to the total number of elements.",
        },
      ],
    },
  ],
  topics: [
    {
      key: "t1",
      title: "Recursion",
      summary: "Functions that call themselves, base case and recursive case, and how recursion relates to loops.",
      parentKey: null,
      prerequisiteKeys: [],
      weight: 8,
      chunks: [1, 2, 3],
      thin: false,
      elements: [
        {
          type: "concept",
          title: "Recursive function",
          statement:
            "A recursive function calls itself to solve a smaller instance of the same problem and needs a base case and a recursive case.",
          details: { parts: ["base case", "recursive case"] },
          difficulty: 2,
          sources: [1],
        },
        {
          type: "principle",
          title: "Missing base case",
          statement:
            "Without a base case the function calls itself until the call stack overflows.",
          prerequisiteTitles: ["Recursive function"],
          difficulty: 2,
          sources: [1],
        },
        {
          type: "procedure",
          title: "Evaluating factorial(3)",
          statement:
            "The call factorial(3) evaluates 3 times factorial(2), which evaluates 2 times factorial(1), which evaluates 1 times factorial(0); the base case factorial of 0 is 1 and the result is 6.",
          prerequisiteTitles: ["Recursive function"],
          difficulty: 3,
          sources: [2],
        },
        {
          type: "argument",
          title: "Recursion versus loops",
          statement:
            "Every recursion can be rewritten as a loop, which avoids the cost of many stack frames, while a recursive solution is often shorter and closer to the mathematical definition.",
          difficulty: 3,
          sources: [3],
        },
      ],
    },
    {
      key: "t2",
      title: "Divide-and-conquer sorting",
      summary: "Merge sort and quicksort, their running times and the merge step.",
      parentKey: null,
      prerequisiteKeys: ["t1"],
      weight: 8,
      chunks: [4, 5, 6],
      thin: false,
      elements: [
        {
          type: "procedure",
          title: "Merge sort",
          statement:
            "Merge sort splits the list into two halves, sorts each half recursively and merges the two sorted halves.",
          prerequisiteTitles: [],
          difficulty: 3,
          sources: [1],
        },
        {
          type: "fact",
          title: "Running time of merge sort",
          statement:
            "The running time of merge sort is n log n in the best, average and worst case, and it needs additional memory proportional to n.",
          prerequisiteTitles: ["Merge sort"],
          difficulty: 2,
          sources: [1],
        },
        {
          type: "procedure",
          title: "Quicksort",
          statement:
            "Quicksort chooses a pivot element, partitions the list into elements smaller and larger than the pivot and sorts both parts recursively.",
          difficulty: 3,
          sources: [2],
        },
        {
          type: "fact",
          title: "Running time of quicksort",
          statement:
            "The average running time of quicksort is n log n, but the worst case is n squared, for example when the pivot is always the smallest element.",
          prerequisiteTitles: ["Quicksort"],
          difficulty: 3,
          sources: [2],
        },
        {
          type: "procedure",
          title: "Merging two sorted lists",
          statement:
            "To merge two sorted lists, compare the first elements of both lists, move the smaller one to the result and repeat until one list is empty, then append the rest of the other list.",
          difficulty: 2,
          sources: [3],
        },
      ],
    },
  ],
}
