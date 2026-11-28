import { describe, expect, it } from "vitest"
import {
  formatClock,
  locatorQuery,
  materialViewerHref,
  mediaSecondsFor,
  parseLocatorLabel,
  parseViewerLocator,
  pdfPageFor,
} from "./locator"

describe("parseLocatorLabel", () => {
  it.each([
    ["p. 4", { kind: "page", start: 4 }],
    ["pp. 4–5", { kind: "page", start: 4, end: 5 }],
    ["slide 12", { kind: "slide", start: 12 }],
    ["slides 3-5", { kind: "slide", start: 3, end: 5 }],
    ["line 7", { kind: "line", start: 7 }],
    ["12:30", { kind: "timestamp", start: 750 }],
    ["1:02:03", { kind: "timestamp", start: 3723 }],
    ["12:30–14:00", { kind: "timestamp", start: 750, end: 840 }],
  ])("reads %s", (label, expected) => {
    expect(parseLocatorLabel(label)).toEqual(expected)
  })

  it.each([null, undefined, "", "Chapter 3", "slide"])("returns null for %s", (label) => {
    expect(parseLocatorLabel(label as string | null)).toBeNull()
  })
})

describe("viewer URLs", () => {
  it("maps each locator kind to its query parameter", () => {
    expect(locatorQuery({ kind: "page", start: 4 })).toBe("page=4")
    expect(locatorQuery({ kind: "slide", start: 13 })).toBe("slide=13")
    expect(locatorQuery({ kind: "timestamp", start: 750.9 })).toBe("t=750")
    expect(locatorQuery({ kind: "line", start: 3 })).toBe("line=3")
  })

  it("links to the plain viewer without a locator", () => {
    expect(materialViewerHref("m1", null)).toBe("/materials/m1")
    expect(materialViewerHref("m1", { kind: "slide", start: 13 })).toBe("/materials/m1?slide=13")
  })

  it("round-trips through parseViewerLocator", () => {
    expect(parseViewerLocator({ page: "7" })).toEqual({ kind: "page", start: 7 })
    expect(parseViewerLocator({ slide: "13" })).toEqual({ kind: "slide", start: 13 })
    expect(parseViewerLocator({ t: "90" })).toEqual({ kind: "timestamp", start: 90 })
    expect(parseViewerLocator({ t: "0" })).toEqual({ kind: "timestamp", start: 0 })
    expect(parseViewerLocator({ line: "5" })).toEqual({ kind: "line", start: 5 })
  })

  it("ignores junk, zero pages and arrays take their first value", () => {
    expect(parseViewerLocator({ page: "0" })).toBeNull()
    expect(parseViewerLocator({ page: "abc", slide: "-3" })).toBeNull()
    expect(parseViewerLocator({ page: ["3", "4"] })).toEqual({ kind: "page", start: 3 })
    expect(parseViewerLocator({})).toBeNull()
  })

  it("derives the PDF page and the media position", () => {
    expect(pdfPageFor({ kind: "slide", start: 5 })).toBe(5)
    expect(pdfPageFor({ kind: "timestamp", start: 5 })).toBeNull()
    expect(mediaSecondsFor({ kind: "timestamp", start: 42 })).toBe(42)
    expect(mediaSecondsFor({ kind: "page", start: 2 })).toBeNull()
  })
})

describe("formatClock", () => {
  it("formats minutes and hours", () => {
    expect(formatClock(750)).toBe("12:30")
    expect(formatClock(3723)).toBe("1:02:03")
    expect(formatClock(5)).toBe("0:05")
  })
})
