import { readFileSync } from "node:fs"
import path from "node:path"
import { describe, expect, it } from "vitest"
import { strToU8, zipSync } from "fflate"
import { chunkSegments } from "./chunker"
import { extractDocxSegments } from "./docx"
import { extractPdfSegments, pdfSegments, type PdfPage } from "./pdf"
import { extractPptxSegments } from "./pptx"
import { markdownSegments, textSegments } from "./text"
import { transcriptSegments } from "./transcript"
import { extractXlsxSegments } from "./xlsx"
import { ZipLimitError } from "./zip"

const fixture = (name: string) => readFileSync(path.join(__dirname, "fixtures", name))
const bytes = (name: string) => new Uint8Array(fixture(name))

describe("PDF", () => {
  it("returns one segment per page section with page locators and heading paths", async () => {
    const segments = await extractPdfSegments(bytes("headings.pdf"))
    expect(segments.map((s) => [s.locator?.label, s.headingPath])).toEqual([
      ["p. 1", ["1 Introduction"]],
      ["p. 2", ["1 Introduction", "1.1 Background"]],
      ["p. 3", ["1 Introduction", "1.1 Background"]],
      ["p. 3", ["2 Method"]],
    ])
    expect(segments[0]!.text).toBe(
      [
        "1 Introduction",
        "Spaced repetition schedules reviews just before forgetting. It is one of the best studied learning techniques.",
        "A second paragraph starts here after a clear gap. It ends the first page.",
      ].join("\n\n")
    )
  })

  it("marks a sentence broken by a page break as continued", async () => {
    const segments = await extractPdfSegments(bytes("headings.pdf"))
    expect(segments[2]!.continuesPrevious).toBe(true)
    expect(segments[1]!.continuesPrevious).toBeUndefined()
    const chunks = chunkSegments(segments)
    const spanning = chunks.filter((c) => c.segmentRange[0] !== c.segmentRange[1])
    expect(spanning).toHaveLength(1)
    expect(spanning[0]!.locator).toMatchObject({ kind: "page", start: 2, end: 3, label: "pp. 2–3" })
    expect(spanning[0]!.content).toContain("exponentially and the decay slows down")
    // Page 1 and the "2 Method" section stay in chunks of their own.
    expect(chunks.map((c) => c.locator?.label)).toEqual(["p. 1", "pp. 2–3", "p. 3"])
  })

  it("drops running headers, footers and page numbers repeated on most pages", async () => {
    const segments = await extractPdfSegments(bytes("furniture.pdf"))
    const text = segments.map((s) => s.text).join("\n")
    expect(text).not.toContain("Lecture 4")
    expect(text).not.toMatch(/Page \d/)
    expect(text).toContain("This is the body text of part 3.")
    expect(segments).toHaveLength(5)
  })

  it("detects no headings when the font size never varies", () => {
    const line = (text: string, y: number) => ({ text, y, size: 11 })
    const pages: PdfPage[] = [
      { number: 1, height: 792, lines: [line("Looks like a title", 700), line("Body text follows.", 680)] },
    ]
    const segments = pdfSegments(pages)
    expect(segments).toHaveLength(1)
    expect(segments[0]!.headingPath).toEqual([])
  })

  it("detects no headings when large type dominates the document", () => {
    const pages: PdfPage[] = [
      {
        number: 1,
        height: 792,
        lines: [
          { text: "Big line one", y: 700, size: 24 },
          { text: "Big line two", y: 650, size: 24 },
          { text: "small", y: 600, size: 10 },
        ],
      },
    ]
    expect(pdfSegments(pages)[0]!.headingPath).toEqual([])
  })

  it("returns nothing for a PDF page without text", () => {
    expect(pdfSegments([{ number: 1, height: 792, lines: [] }])).toEqual([])
  })
})

describe("PPTX", () => {
  it("returns one segment per slide in presentation order, with title heading and notes", () => {
    const segments = extractPptxSegments(bytes("slides.pptx"))
    expect(segments.map((s) => [s.kind, s.locator?.label, s.headingPath])).toEqual([
      ["text", "slide 1", ["Welcome"]],
      ["notes", "slide 1", ["Welcome"]],
      ["text", "slide 2", ["Forgetting curve"]], // slide3.xml is second in the deck
      ["text", "slide 3", ["Spacing effect"]],
      ["notes", "slide 3", ["Spacing effect"]],
    ])
    expect(segments[0]!.text).toBe("Welcome\n\nCourse overview\n\nGrading & exams")
    expect(segments[1]!.text).toBe("Say hello and explain the exam format.")
    expect(segments[4]!.text).toBe("Mention Cepeda 2006.")
  })

  it("keeps notes in their own chunk and never merges slides", () => {
    const chunks = chunkSegments(extractPptxSegments(bytes("slides.pptx")))
    expect(chunks.map((c) => c.locator?.label)).toEqual([
      "slide 1",
      "slide 1",
      "slide 2",
      "slide 3",
      "slide 3",
    ])
    expect(chunks.every((c) => c.segmentRange[0] === c.segmentRange[1])).toBe(true)
  })

  it("rejects a zip bomb before inflating it", () => {
    const bomb = zipSync({ "ppt/slides/slide1.xml": [new Uint8Array(300 * 1024 * 1024), { level: 9 }] })
    expect(bomb.length).toBeLessThan(1024 * 1024)
    const started = Date.now()
    expect(() => extractPptxSegments(bomb)).toThrow(ZipLimitError)
    expect(Date.now() - started).toBeLessThan(1000)
  }, 60_000)

  it("does not read parts it does not need", () => {
    const zip = zipSync({
      "ppt/slides/slide1.xml": strToU8("<a:t>Only</a:t>"),
      "ppt/media/huge.bin": [new Uint8Array(300 * 1024 * 1024), { level: 9 }],
    })
    // The bomb entry is not an accepted part, so it is neither counted nor inflated.
    expect(extractPptxSegments(zip).map((s) => s.text)).toEqual(["Only"])
  }, 60_000)
})

describe("XLSX", () => {
  it("returns one table segment per sheet with a sheet locator", () => {
    const segments = extractXlsxSegments(bytes("sheets.xlsx"))
    expect(segments.map((s) => [s.kind, s.locator, s.headingPath])).toEqual([
      ["table", { kind: "page", start: 1, label: 'sheet "Vocabulary"' }, ["Vocabulary"]],
      ["table", { kind: "page", start: 2, label: 'sheet "Dates"' }, ["Dates"]],
    ])
    expect(segments[0]!.text).toBe("Vocabulary\nWord | Meaning\nHaus | house (building)")
    expect(segments[1]!.text).toBe("Dates\nEvent |  | Year\nTreaty |  | 1648")
  })
})

describe("DOCX", () => {
  it("builds sections from heading styles with nested heading paths", async () => {
    const segments = await extractDocxSegments(fixture("headings.docx"))
    expect(segments.map((s) => s.headingPath)).toEqual([
      ["Thermodynamics"],
      ["Thermodynamics", "First law"],
      ["Thermodynamics", "First law", "Internal energy"],
      ["Thermodynamics", "Second law"],
      ["Statistical mechanics"],
    ])
    expect(segments[0]!.text).toBe("Thermodynamics\n\nIntro paragraph before any subsection.")
    expect(segments[2]!.text).toBe("Internal energy\n\nU changes by heat added minus work done.")
  })

  it("uses a paragraph-range locator (no page numbers exist)", async () => {
    const segments = await extractDocxSegments(fixture("headings.docx"))
    expect(segments.map((s) => s.locator)).toEqual([
      { kind: "line", start: 1, end: 2, label: "¶ 1–2" },
      { kind: "line", start: 3, end: 4, label: "¶ 3–4" },
      { kind: "line", start: 5, end: 6, label: "¶ 5–6" },
      { kind: "line", start: 7, end: 8, label: "¶ 7–8" },
      { kind: "line", start: 9, end: 10, label: "¶ 9–10" },
    ])
    const chunks = chunkSegments(segments)
    expect(chunks).toHaveLength(5)
    expect(chunks[2]!.locator!.label).toBe("¶ 5–6")
  })
})

describe("Markdown and plain text", () => {
  const md = fixture("notes.md").toString("utf8")

  it("builds sections with heading paths and verbatim line ranges", () => {
    const segments = markdownSegments(md)
    expect(segments.map((s) => [s.headingPath, s.locator?.label])).toEqual([
      [[], "line 1"],
      [["Algorithms"], "lines 3–5"],
      [["Algorithms", "Sorting"], "lines 7–14"],
      [["Algorithms", "Sorting", "Quicksort"], "lines 16–18"],
      [["Algorithms", "Searching"], "lines 20–22"],
      [["Data structures"], "lines 24–26"],
    ])
  })

  it("does not treat # inside a fenced code block as a heading", () => {
    const segments = markdownSegments(md)
    expect(segments.some((s) => s.headingPath?.includes("not a heading, it is a comment in a fence"))).toBe(false)
    expect(segments[2]!.text).toContain("# not a heading")
  })

  it("gives chunks exact line ranges inside a section", () => {
    const chunks = chunkSegments(markdownSegments(md))
    const quick = chunks.find((c) => c.content.includes("Quicksort picks a pivot"))!
    expect(quick.locator).toMatchObject({ kind: "line", start: 16, end: 18 })
    expect(quick.headingPath).toEqual(["Algorithms", "Sorting", "Quicksort"])
  })

  it("folds a heading with no text of its own into the next section", () => {
    const segments = markdownSegments("# A\n\n## B\n\nText of B.\n")
    expect(segments).toHaveLength(1)
    expect(segments[0]!.text).toBe("# A\n\n## B\n\nText of B.")
    expect(segments[0]!.headingPath).toEqual(["A", "B"])
    expect(segments[0]!.locator).toMatchObject({ start: 1, end: 5 })
  })

  it("treats code as line-addressed code and CSV as a table", () => {
    const code = textSegments("def f():\n    return 1\n", "a.py")
    expect(code[0]).toMatchObject({ kind: "code", lineBase: 1 })
    expect(code[0]!.locator!.label).toBe("lines 1–2")
    expect(textSegments("a,b\n1,2\n", "t.csv")[0]!.kind).toBe("table")
    expect(textSegments("Just prose.\n", "n.txt")[0]!.kind).toBe("text")
    expect(textSegments("  \n\n", "n.txt")).toEqual([])
  })
})

describe("transcripts", () => {
  it("turns provider segments into timestamp locators", () => {
    const segs = transcriptSegments({
      text: "Hello there. General Kenobi.",
      segments: [
        { text: " Hello there.", startSecond: 0, endSecond: 4.26 },
        { text: " General Kenobi.", startSecond: 4.26, endSecond: 9 },
      ],
    })
    expect(segs.map((s) => [s.text, s.locator?.label])).toEqual([
      ["Hello there.", "0:00–0:04"],
      ["General Kenobi.", "0:04–0:09"],
    ])
    expect(segs[0]!.locator).toMatchObject({ kind: "timestamp", start: 0, end: 4.3 })
  })

  it("falls back to one segment with an unknown locator when there are no timestamps", () => {
    expect(transcriptSegments({ text: "  Plain text only.  " })).toEqual([
      { text: "Plain text only.", kind: "transcript", locator: null },
    ])
    expect(transcriptSegments({ text: "x", segments: [] })[0]!.locator).toBeNull()
    expect(transcriptSegments({ text: "  " })).toEqual([])
  })
})
