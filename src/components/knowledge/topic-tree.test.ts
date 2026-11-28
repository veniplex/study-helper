import { describe, expect, it } from "vitest"
import {
  applySiblingOrder,
  dropOnSibling,
  groupByParent,
  moveSibling,
  siblingIds,
  totalEffortMinutes,
  weakestTopic,
} from "./topic-tree"

const topics = [
  { id: "a", parentId: null },
  { id: "a1", parentId: "a" },
  { id: "a2", parentId: "a" },
  { id: "b", parentId: null },
  { id: "b1", parentId: "b" },
  { id: "c", parentId: null },
]

describe("groupByParent", () => {
  it("groups children under their top-level topic in order", () => {
    const groups = groupByParent(topics)
    expect(groups.map((g) => [g.root.id, g.children.map((c) => c.id)])).toEqual([
      ["a", ["a1", "a2"]],
      ["b", ["b1"]],
      ["c", []],
    ])
  })

  it("treats a topic whose parent is not visible as top level", () => {
    const groups = groupByParent([
      { id: "x", parentId: "gone" },
      { id: "y", parentId: null },
    ])
    expect(groups.map((g) => g.root.id)).toEqual(["x", "y"])
  })

  it("folds deeper levels under the top-level ancestor", () => {
    const groups = groupByParent([
      { id: "a", parentId: null },
      { id: "a1", parentId: "a" },
      { id: "a11", parentId: "a1" },
    ])
    expect(groups[0]!.children.map((c) => c.id)).toEqual(["a1", "a11"])
  })
})

describe("reordering", () => {
  it("lists siblings in flat order", () => {
    expect(siblingIds(topics, "a2")).toEqual(["a1", "a2"])
    expect(siblingIds(topics, "b")).toEqual(["a", "b", "c"])
  })

  it("moves a child up without touching other groups", () => {
    expect(moveSibling(topics, "a2", -1)).toEqual(["a", "a2", "a1", "b", "b1", "c"])
  })

  it("moves a top-level topic down within the top level", () => {
    expect(moveSibling(topics, "a", 1)).toEqual(["b", "a1", "a2", "a", "b1", "c"])
  })

  it("returns null at the ends", () => {
    expect(moveSibling(topics, "a1", -1)).toBeNull()
    expect(moveSibling(topics, "c", 1)).toBeNull()
  })

  it("drops onto a sibling and ignores a non-sibling", () => {
    expect(dropOnSibling(topics, "a1", "a2")).toEqual(["a", "a2", "a1", "b", "b1", "c"])
    expect(dropOnSibling(topics, "a1", "b1")).toBeNull()
    expect(dropOnSibling(topics, "a1", "a1")).toBeNull()
  })

  it("applySiblingOrder fills the old slots", () => {
    expect(applySiblingOrder(["x", "a", "y", "b"], ["a", "b"], ["b", "a"])).toEqual([
      "x",
      "b",
      "y",
      "a",
    ])
  })
})

describe("weakestTopic", () => {
  const base = { elements: 3, relevant: true }
  it("picks the lowest readiness among started topics", () => {
    expect(
      weakestTopic([
        { id: "a", readiness: 0.7, ...base },
        { id: "b", readiness: 0.3, ...base },
        { id: "c", readiness: null, ...base },
      ])
    ).toBe("b")
  })

  it("falls back to the first usable topic when nothing was started", () => {
    expect(
      weakestTopic([
        { id: "a", readiness: null, elements: 0, relevant: true },
        { id: "b", readiness: null, ...base },
      ])
    ).toBe("b")
  })

  it("skips thin and not relevant topics", () => {
    expect(
      weakestTopic([
        { id: "a", readiness: 0.1, thin: true, ...base },
        { id: "b", readiness: 0.2, elements: 3, relevant: false },
      ])
    ).toBeNull()
  })
})

describe("totalEffortMinutes", () => {
  it("sums known parts and returns null when none is known", () => {
    expect(totalEffortMinutes({ learn: 20, consolidate: null, simulate: 10 })).toBe(30)
    expect(totalEffortMinutes({ learn: null, consolidate: null, simulate: null })).toBeNull()
  })
})
