import { describe, expect, it } from "vitest"
import { isProcessing, materialKind, materialStatus } from "./material-status"

const file = { kind: "file" as const, mimeType: null, name: "x" }

describe("materialKind", () => {
  it.each([
    [{ ...file, name: "Lecture 4.pdf", mimeType: "application/pdf" }, "pdf"],
    [
      {
        ...file,
        name: "deck.pptx",
        mimeType: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
      },
      "slides",
    ],
    [{ ...file, name: "rec.m4a", mimeType: "audio/mp4" }, "audio"],
    [{ ...file, name: "talk.mp4", mimeType: "video/mp4" }, "video"],
    [{ ...file, name: "fig.png", mimeType: "image/png" }, "image"],
    [{ ...file, name: "all.zip", mimeType: "application/zip" }, "archive"],
    [{ ...file, name: "solve.py", mimeType: "text/x-python" }, "code"],
    [{ ...file, name: "grades.xlsx", mimeType: null }, "sheet"],
    [{ ...file, name: "notes.docx", mimeType: null }, "document"],
    [{ kind: "link" as const, mimeType: null, name: "Site" }, "link"],
  ])("recognises %j as %s", (item, expected) => {
    expect(materialKind(item)).toBe(expected)
  })
})

describe("materialStatus", () => {
  it("has no status for links", () => {
    expect(materialStatus({ kind: "link" })).toBeNull()
  })

  it("orders the pipeline steps", () => {
    const steps = ["pending", "extracting", "embedding", "summarizing", "ready"].map(
      (s) => materialStatus({ kind: "file", extractionStatus: s })!.step
    )
    expect(steps).toEqual([1, 2, 3, 4, 5])
  })

  it("marks running states and gives the index progress", () => {
    const view = materialStatus({
      kind: "file",
      extractionStatus: "embedding",
      chunksTotal: 40,
      chunksEmbedded: 10,
    })!
    expect(view.running).toBe(true)
    expect(view.percent).toBe(25)
    expect(materialStatus({ kind: "file", extractionStatus: "embedding" })!.percent).toBeNull()
  })

  it("maps failed, skipped and ready to their tones and treats unknown values as ready", () => {
    expect(materialStatus({ kind: "file", extractionStatus: "failed" })).toMatchObject({
      tone: "rose",
      running: false,
    })
    expect(materialStatus({ kind: "file", extractionStatus: "skipped" })).toMatchObject({
      tone: "lemon",
      running: false,
    })
    expect(materialStatus({ kind: "file", extractionStatus: "ready" })).toMatchObject({
      tone: "mint",
      running: false,
    })
    expect(materialStatus({ kind: "file", extractionStatus: "whatever" })!.key).toBe("ready")
  })

  it("isProcessing is true only while the pipeline moves", () => {
    expect(isProcessing({ kind: "file", extractionStatus: "extracting" })).toBe(true)
    expect(isProcessing({ kind: "file", extractionStatus: "failed" })).toBe(false)
    expect(isProcessing({ kind: "link" })).toBe(false)
  })
})
